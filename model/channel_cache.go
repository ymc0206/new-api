package model

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"math/rand"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/logger"
	kitdto "github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
)

var group2model2channels map[string]map[string][]int // enabled channel
var channelsIDM map[int]*Channel                     // all channels include disabled
// channel2advancedCustomConfig caches parsed Advanced Custom (type 58) configs so
// path-aware selection avoids re-parsing JSON per request. Refreshed on full sync.
var channel2advancedCustomConfig map[int]*kitdto.AdvancedCustomConfig
var channelSyncLock sync.RWMutex

// channelCacheReloadLock runs one channel cache reload at a time, so a reload
// that read the database earlier never publishes over a later one.
var channelCacheReloadLock sync.Mutex

func InitChannelCache() {
	channelCacheReloadLock.Lock()
	defer channelCacheReloadLock.Unlock()
	if !common.MemoryCacheEnabled {
		InvalidatePricingCache()
		rebuildTaskAliasView()
		return
	}
	newChannelId2channel := make(map[int]*Channel)
	newChannel2advancedCustomConfig := make(map[int]*kitdto.AdvancedCustomConfig)
	var channels []*Channel
	if err := DB.Find(&channels).Error; err != nil {
		// Publishing a cache built from no channels would drop every route.
		common.SysError(common.LogText("channel cache: failed to load channels, keeping the previous cache: %v", err))
		return
	}
	for _, channel := range channels {
		newChannelId2channel[channel.Id] = channel
		if channel.Type == constant.ChannelTypeAdvancedCustom {
			if config := channel.GetOtherSettings().AdvancedCustom; config != nil {
				newChannel2advancedCustomConfig[channel.Id] = config
			}
		}
	}
	var abilities []*Ability
	abilitiesErr := DB.Find(&abilities).Error
	if abilitiesErr != nil {
		// Routes below come from channels; abilities only names the groups.
		common.SysError(common.LogText("channel cache: failed to load abilities, building routes from channels only: %v", abilitiesErr))
	}
	groups := make(map[string]bool)
	for _, ability := range abilities {
		groups[ability.Group] = true
	}
	newGroup2model2channels := make(map[string]map[string][]int)
	for group := range groups {
		newGroup2model2channels[group] = make(map[string][]int)
	}
	enabledChannels := make([]*Channel, 0, len(channels))
	for _, channel := range channels {
		if channel.Status == common.ChannelStatusEnabled {
			enabledChannels = append(enabledChannels, channel)
		}
	}
	// Sort enabled channels once by descending priority so every (group, model)
	// bucket is populated in descending priority order without per-bucket sorts.
	slices.SortFunc(enabledChannels, func(a, b *Channel) int {
		return cmp.Compare(b.GetPriority(), a.GetPriority())
	})
	for _, channel := range enabledChannels {
		models := channel.GetModels()
		for group := range strings.SplitSeq(channel.Group, ",") {
			// Channels and abilities are read in two queries without a shared
			// snapshot, and a channel write updates the two tables separately.
			// An edit between the reads can leave a group out of abilities.
			model2channels := newGroup2model2channels[group]
			if model2channels == nil {
				if abilitiesErr == nil {
					common.SysLog(common.LogText("channel cache: group %q of channel #%d has no abilities rows", group, channel.Id))
				}
				model2channels = make(map[string][]int)
				newGroup2model2channels[group] = model2channels
			}
			for _, model := range models {
				model2channels[model] = append(model2channels[model], channel.Id)
			}
		}
	}

	channelSyncLock.Lock()
	group2model2channels = newGroup2model2channels
	for i, channel := range newChannelId2channel {
		if channel.ChannelInfo.IsMultiKey {
			channel.Keys = channel.GetKeys()
			if channel.ChannelInfo.MultiKeyMode == constant.MultiKeyModePolling {
				if oldChannel, ok := channelsIDM[i]; ok {
					// 存在旧的渠道，如果是多key且轮询，保留轮询索引信息
					if oldChannel.ChannelInfo.IsMultiKey && oldChannel.ChannelInfo.MultiKeyMode == constant.MultiKeyModePolling {
						channel.ChannelInfo.MultiKeyPollingIndex = oldChannel.ChannelInfo.MultiKeyPollingIndex
					}
				}
			}
		}
	}
	channelsIDM = newChannelId2channel
	channel2advancedCustomConfig = newChannel2advancedCustomConfig
	channelSyncLock.Unlock()
	// Lock ordering: InvalidatePricingCache acquires updatePricingLock, and
	// GetPricing (holding updatePricingLock) nests channelSyncLock.RLock via
	// loadPricingAdvancedCustomConfigs. channelSyncLock MUST be released before
	// invalidating the pricing cache, otherwise the reversed order deadlocks.
	InvalidatePricingCache()
	rebuildTaskAliasView()
	common.SysLog(common.LogText("channels synced from database"))
}

func SyncChannelCache(frequency int) {
	for {
		time.Sleep(time.Duration(frequency) * time.Second)
		common.SysLog(common.LogText("syncing channels from database"))
		InitChannelCache()
	}
}

type ChannelCandidateFilter func(channel *Channel) bool

type ChannelSelectionCandidate struct {
	ChannelID   int    `json:"channel_id"`
	ChannelName string `json:"channel_name"`
	Priority    int64  `json:"priority"`
	Weight      int    `json:"weight"`
	Status      int    `json:"status"`
}

// ChannelSelectionSnapshot is a single-attempt view of the channels eligible
// for a group/model/path. Callers may reuse it for cooldown checks, weighted
// selection and diagnostics without reloading the candidate set. A new
// snapshot must be loaded for every retry so channel updates remain visible.
type ChannelSelectionSnapshot struct {
	channels    []*Channel
	candidates  []ChannelSelectionCandidate
	cacheBacked bool
}

func newChannelSelectionSnapshot(channels []*Channel, cacheBacked bool) *ChannelSelectionSnapshot {
	candidates := make([]ChannelSelectionCandidate, 0, len(channels))
	for _, channel := range channels {
		if channel == nil {
			continue
		}
		candidates = append(candidates, ChannelSelectionCandidate{
			ChannelID:   channel.Id,
			ChannelName: channel.Name,
			Priority:    channel.GetPriority(),
			Weight:      channel.GetWeight(),
			Status:      channel.Status,
		})
	}
	return &ChannelSelectionSnapshot{channels: channels, candidates: candidates, cacheBacked: cacheBacked}
}

func (snapshot *ChannelSelectionSnapshot) Candidates() []ChannelSelectionCandidate {
	if snapshot == nil {
		return nil
	}
	return append([]ChannelSelectionCandidate(nil), snapshot.candidates...)
}

func (snapshot *ChannelSelectionSnapshot) Select(retry int, filter ChannelCandidateFilter) (*Channel, error) {
	if snapshot == nil {
		return nil, nil
	}
	if snapshot.cacheBacked {
		channelSyncLock.RLock()
		defer channelSyncLock.RUnlock()
	}
	channels := snapshot.channels
	if filter != nil {
		channels = make([]*Channel, 0, len(snapshot.channels))
		for _, channel := range snapshot.channels {
			if filter(channel) {
				channels = append(channels, channel)
			}
		}
	}
	return selectRandomChannelByPriority(channels, retry)
}

// LoadSatisfiedChannelSelectionSnapshot loads the exact candidate set used by
// filtered channel selection. The database path intentionally preserves the
// existing exact-model behavior; the cache path retains its normalized-model
// fallback.
func LoadSatisfiedChannelSelectionSnapshot(group string, modelName string, requestPath string) (*ChannelSelectionSnapshot, error) {
	return LoadSatisfiedChannelSelectionSnapshotWithFilters(group, modelName, []dto.ChannelFilter{{
		Kind: dto.FilterRequestPath, RequestPath: requestPath,
	}})
}

func LoadSatisfiedChannelSelectionSnapshotWithFilters(group string, modelName string, filters []dto.ChannelFilter) (*ChannelSelectionSnapshot, error) {
	if !common.MemoryCacheEnabled {
		return loadSatisfiedChannelSelectionSnapshotFromDB(group, modelName, filters)
	}

	channelSyncLock.RLock()
	defer channelSyncLock.RUnlock()

	groupModels := cachedGroupModels(group)
	channelIDs, _ := filterCandidateIDs(groupModels[modelName], modelName, filters)
	if len(channelIDs) == 0 {
		normalizedModel := ratio_setting.RoutingMatchModelName(modelName)
		channelIDs, _ = filterCandidateIDs(groupModels[normalizedModel], modelName, filters)
	}

	channels := make([]*Channel, 0, len(channelIDs))
	for _, channelID := range channelIDs {
		channel, ok := channelsIDM[channelID]
		if !ok {
			return nil, fmt.Errorf("database consistency error: channel #%d does not exist, please contact the administrator", channelID)
		}
		channels = append(channels, channel)
	}
	return newChannelSelectionSnapshot(channels, true), nil
}

// ListSatisfiedChannelCandidates returns the deterministic candidate snapshot
// used to explain routing decisions. It never performs weighted selection.
func ListSatisfiedChannelCandidates(group string, modelName string, requestPath string) ([]ChannelSelectionCandidate, error) {
	if !common.MemoryCacheEnabled {
		return listSatisfiedChannelCandidatesFromDB(group, modelName, requestPath)
	}

	channelSyncLock.RLock()
	defer channelSyncLock.RUnlock()

	filters := []dto.ChannelFilter{{Kind: dto.FilterRequestPath, RequestPath: requestPath}}
	groupModels := cachedGroupModels(group)
	channelIDs, _ := filterCandidateIDs(groupModels[modelName], modelName, filters)
	if len(channelIDs) == 0 {
		normalizedModel := ratio_setting.RoutingMatchModelName(modelName)
		channelIDs, _ = filterCandidateIDs(groupModels[normalizedModel], modelName, filters)
	}

	candidates := make([]ChannelSelectionCandidate, 0, len(channelIDs))
	seen := make(map[int]struct{}, len(channelIDs))
	for _, channelID := range channelIDs {
		if _, exists := seen[channelID]; exists {
			continue
		}
		channel, ok := channelsIDM[channelID]
		if !ok {
			return nil, fmt.Errorf("数据库一致性错误，渠道# %d 不存在，请联系管理员修复", channelID)
		}
		seen[channelID] = struct{}{}
		candidates = append(candidates, ChannelSelectionCandidate{
			ChannelID:   channel.Id,
			ChannelName: channel.Name,
			Priority:    channel.GetPriority(),
			Weight:      channel.GetWeight(),
			Status:      channel.Status,
		})
	}
	return candidates, nil
}

func listSatisfiedChannelCandidatesFromDB(group string, modelName string, requestPath string) ([]ChannelSelectionCandidate, error) {
	abilities, err := findGroupAbilities(group, modelName)
	if err != nil {
		return nil, err
	}
	if len(abilities) == 0 {
		normalizedModel := ratio_setting.FormatMatchingModelName(modelName)
		if normalizedModel != modelName {
			abilities, err = findGroupAbilities(group, normalizedModel)
			if err != nil {
				return nil, err
			}
		}
	}
	abilities = filterAbilitiesByRequestPathAndModel(abilities, requestPath, modelName)
	if len(abilities) == 0 {
		return nil, nil
	}

	channelIDs := make([]int, 0, len(abilities))
	seen := make(map[int]struct{}, len(abilities))
	for _, ability := range abilities {
		if _, exists := seen[ability.ChannelId]; exists {
			continue
		}
		seen[ability.ChannelId] = struct{}{}
		channelIDs = append(channelIDs, ability.ChannelId)
	}

	var channels []*Channel
	if err := DB.Where("id IN ?", channelIDs).Find(&channels).Error; err != nil {
		return nil, err
	}
	channelByID := make(map[int]*Channel, len(channels))
	for _, channel := range channels {
		channelByID[channel.Id] = channel
	}

	candidates := make([]ChannelSelectionCandidate, 0, len(channelIDs))
	for _, channelID := range channelIDs {
		channel, exists := channelByID[channelID]
		if !exists {
			return nil, fmt.Errorf("database consistency error: channel #%d does not exist, please contact the administrator", channelID)
		}
		candidates = append(candidates, ChannelSelectionCandidate{
			ChannelID:   channel.Id,
			ChannelName: channel.Name,
			Priority:    channel.GetPriority(),
			Weight:      channel.GetWeight(),
			Status:      channel.Status,
		})
	}
	return candidates, nil
}

// Caller holds channelSyncLock. Each node can use either side of a committed
// rename until its channel cache is refreshed, including requests already open.
func cachedGroupModels(group string) map[string][]int {
	models, _ := common.LookupGroupWithRefresh(group, func(name string) (map[string][]int, bool) {
		value := group2model2channels[name]
		return value, len(value) > 0
	})
	return models
}

func GetRandomSatisfiedChannel(group string, model string, retry int, requestPath string) (*Channel, error) {
	return GetRandomSatisfiedChannelWithFilter(group, model, retry, requestPath, nil)
}

func GetRandomSatisfiedChannelWithFilter(group string, model string, retry int, requestPath string, filter ChannelCandidateFilter) (*Channel, error) {
	// if memory cache is disabled, get channel directly from database
	if !common.MemoryCacheEnabled {
		return GetChannelWithFilter(group, model, retry, requestPath, filter)
	}
	snapshot, err := LoadSatisfiedChannelSelectionSnapshot(group, model, requestPath)
	if err != nil {
		return nil, err
	}
	return snapshot.Select(retry, filter)
}

func GetRandomSatisfiedChannelWithConstraints(group string, model string, retry int, filters []dto.ChannelFilter) (*Channel, error) {
	if !common.MemoryCacheEnabled {
		return GetChannelWithConstraints(group, model, max(retry, 0), filters)
	}
	snapshot, err := LoadSatisfiedChannelSelectionSnapshotWithFilters(group, model, filters)
	if err != nil {
		return nil, err
	}
	return snapshot.Select(retry, nil)
}

func selectRandomChannelByPriority(channels []*Channel, retry int) (*Channel, error) {
	if len(channels) == 0 {
		return nil, nil
	}
	if len(channels) == 1 {
		return channels[0], nil
	}
	// Filters keep the cache order. Database snapshots and stale buckets can
	// be unordered, so sort a private copy only when an inversion is found.
	retry = max(retry, 0)
	start, end, band := 0, len(channels), 0
	for i := 1; i < len(channels); i++ {
		priority := channels[i].GetPriority()
		previous := channels[i-1].GetPriority()
		if priority > previous {
			ordered := slices.Clone(channels)
			slices.SortStableFunc(ordered, func(a, b *Channel) int {
				return cmp.Compare(b.GetPriority(), a.GetPriority())
			})
			return selectRandomChannelByPriority(ordered, retry)
		}
		if priority == previous || end != len(channels) {
			continue
		}
		if band == retry {
			end = i
		} else {
			start = i
			band++
		}
	}
	return PickWeightedChannel(channels[start:end])
}

// PickWeightedChannel selects among channels at the same priority. A set
// with only zero weights is distributed uniformly.
func PickWeightedChannel(targetChannels []*Channel) (*Channel, error) {
	if len(targetChannels) == 0 {
		return nil, errors.New("no channel found")
	}
	sumWeight := 0
	for _, channel := range targetChannels {
		sumWeight += channel.GetWeight()
	}
	// smoothing factor and adjustment
	smoothingFactor := 1
	smoothingAdjustment := 0

	if sumWeight == 0 {
		// when all channels have weight 0, set sumWeight to the number of channels and set smoothing adjustment to 100
		// each channel's effective weight = 100
		sumWeight = len(targetChannels) * 100
		smoothingAdjustment = 100
	} else if sumWeight/len(targetChannels) < 10 {
		// when the average weight is less than 10, set smoothing factor to 100
		smoothingFactor = 100
	}

	// Calculate the total weight of all channels up to endIdx
	totalWeight := sumWeight * smoothingFactor

	// Generate a random value in the range [0, totalWeight)
	randomWeight := rand.Intn(totalWeight)

	// Find a channel based on its weight
	for _, channel := range targetChannels {
		randomWeight -= channel.GetWeight()*smoothingFactor + smoothingAdjustment
		if randomWeight < 0 {
			return channel, nil
		}
	}
	// return null if no channel is not found
	return nil, errors.New("channel not found")
}

func CacheGetChannel(id int) (*Channel, error) {
	if !common.MemoryCacheEnabled {
		return GetChannelById(id, true)
	}
	channelSyncLock.RLock()
	defer channelSyncLock.RUnlock()

	c, ok := channelsIDM[id]
	if !ok {
		return nil, fmt.Errorf("channel #%d no longer exists", id)
	}
	return c, nil
}

func CacheGetChannelInfo(id int) (*ChannelInfo, error) {
	if !common.MemoryCacheEnabled {
		channel, err := GetChannelById(id, true)
		if err != nil {
			return nil, err
		}
		return &channel.ChannelInfo, nil
	}
	channelSyncLock.RLock()
	defer channelSyncLock.RUnlock()

	c, ok := channelsIDM[id]
	if !ok {
		return nil, fmt.Errorf("channel #%d no longer exists", id)
	}
	return &c.ChannelInfo, nil
}

func CacheUpdateChannelStatus(id int, status int) {
	if !common.MemoryCacheEnabled {
		return
	}
	channelSyncLock.Lock()
	defer channelSyncLock.Unlock()
	if channel, ok := channelsIDM[id]; ok {
		channel.Status = status
	}
	if status != common.ChannelStatusEnabled {
		// delete the channel from group2model2channels
		for group, model2channels := range group2model2channels {
			for model, channels := range model2channels {
				for i, channelId := range channels {
					if channelId == id {
						// remove the channel from the slice
						group2model2channels[group][model] = append(channels[:i], channels[i+1:]...)
						break
					}
				}
			}
		}
	}
}

func CacheUpdateChannel(channel *Channel) {
	if !common.MemoryCacheEnabled {
		return
	}
	channelSyncLock.Lock()
	if channel == nil {
		channelSyncLock.Unlock()
		return
	}

	if channelsIDM == nil {
		channelsIDM = make(map[int]*Channel)
	}
	if oldChannel, ok := channelsIDM[channel.Id]; ok {
		logger.LogDebug(context.Background(), "CacheUpdateChannel before: id=%d, name=%s, status=%d, polling_index=%d", channel.Id, channel.Name, channel.Status, oldChannel.ChannelInfo.MultiKeyPollingIndex)
	}
	channelsIDM[channel.Id] = channel
	if channel2advancedCustomConfig == nil {
		channel2advancedCustomConfig = make(map[int]*kitdto.AdvancedCustomConfig)
	}
	delete(channel2advancedCustomConfig, channel.Id)
	if channel.Type == constant.ChannelTypeAdvancedCustom {
		if config := channel.GetOtherSettings().AdvancedCustom; config != nil {
			channel2advancedCustomConfig[channel.Id] = config
		}
	}
	logger.LogDebug(context.Background(), "CacheUpdateChannel after: id=%d, name=%s, status=%d, polling_index=%d", channel.Id, channel.Name, channel.Status, channel.ChannelInfo.MultiKeyPollingIndex)
	// Lock ordering: do NOT hold channelSyncLock while calling
	// InvalidatePricingCache. GetPricing acquires updatePricingLock first and then
	// channelSyncLock.RLock (via loadPricingAdvancedCustomConfigs); acquiring
	// updatePricingLock while holding channelSyncLock would be an AB-BA deadlock.
	channelSyncLock.Unlock()
	InvalidatePricingCache()
}
