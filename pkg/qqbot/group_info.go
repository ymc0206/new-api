package qqbot

import (
	"cmp"
	"context"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// GroupInfo is display-only. Access decisions always use the group OpenID.
type GroupInfo struct {
	Status      string `json:"status"`
	Name        string `json:"name,omitempty"`
	MemberCount *int   `json:"member_count,omitempty"`
}

type groupInfoEntry struct {
	info    GroupInfo
	expires time.Time
}

type groupInfoCache struct {
	once                      sync.Once
	gate                      chan struct{}
	appID                     string
	entries                   map[string]groupInfoEntry
	requests                  []time.Time
	deniedUntil, limitedUntil time.Time
}

// GroupInfo only resolves IDs from saved settings or signed callbacks.
// QQ requires allowlisting and permits 30 calls per minute. Serialize lookups
// separately from message handling so a denial also covers queued requests.
func (r *Runtime) GroupInfo(ctx context.Context, appID, id string) (GroupInfo, bool) {
	bot := r.currentBot()
	if bot == nil || bot.appID != appID || !groupOpenID.MatchString(id) {
		return GroupInfo{}, false
	}
	if _, saved := bot.managedGroups[id]; !saved {
		known, err := bot.discoveredGroups(ctx)
		if err != nil || !slices.Contains(known, id) {
			return GroupInfo{}, false
		}
	}
	cache := &r.groupInfo
	cache.once.Do(func() { cache.gate = make(chan struct{}, 1) })
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	select {
	case cache.gate <- struct{}{}:
		defer func() { <-cache.gate }()
	case <-ctx.Done():
		return GroupInfo{Status: "unavailable"}, true
	}
	if bot.ctx.Err() != nil || ctx.Err() != nil {
		return GroupInfo{Status: "unavailable"}, true
	}
	if cache.appID != appID {
		cache.appID = appID
		cache.entries = make(map[string]groupInfoEntry)
		cache.deniedUntil = time.Time{}
		cache.limitedUntil = time.Time{}
		cache.requests = nil
	}
	now := bot.now()
	if entry, ok := cache.entries[id]; ok && now.Before(entry.expires) {
		return entry.info, true
	}
	if now.Before(cache.deniedUntil) {
		return GroupInfo{Status: "permission_required"}, true
	}
	for len(cache.requests) > 0 && !cache.requests[0].After(now.Add(-time.Minute)) {
		cache.requests = cache.requests[1:]
	}
	var info GroupInfo
	for attempt := range 2 {
		// A retry also consumes a group lookup from QQ's rolling limit.
		if now.Before(cache.limitedUntil) || len(cache.requests) >= 30 {
			return GroupInfo{Status: "rate_limited"}, true
		}
		cache.requests = append(cache.requests, bot.now())
		var expired bool
		info, expired = bot.fetchGroupInfo(ctx, id)
		if !expired {
			break
		}
		if attempt == 1 || ctx.Err() != nil || bot.ctx.Err() != nil {
			return info, true
		}
	}
	if ctx.Err() != nil || bot.ctx.Err() != nil {
		return GroupInfo{Status: "unavailable"}, true
	}
	ttl := 5 * time.Minute
	switch info.Status {
	case "permission_required":
		cache.deniedUntil = bot.now().Add(ttl)
	case "rate_limited":
		cache.limitedUntil = bot.now().Add(time.Minute)
	case "available", "unavailable":
		if info.Status == "available" {
			ttl = time.Hour
		}
		for key, entry := range cache.entries {
			if !now.Before(entry.expires) {
				delete(cache.entries, key)
			}
		}
		cache.entries[id] = groupInfoEntry{info: info, expires: now.Add(ttl)}
	}
	return info, true
}

func (b *Bot) fetchGroupInfo(ctx context.Context, id string) (info GroupInfo, tokenExpired bool) {
	unavailable := GroupInfo{Status: "unavailable"}
	token, err := b.token(ctx)
	if err != nil {
		return unavailable, false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, b.qqAPI+"/v2/groups/"+id+"/info", nil)
	if err != nil {
		return unavailable, false
	}
	req.Header.Set("Authorization", "QQBot "+token)
	resp, err := b.qqClient.Do(req)
	if err != nil {
		return unavailable, false
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return GroupInfo{Status: "rate_limited"}, false
	}
	var data struct {
		qqAPIError
		ID          string `json:"group_openid"`
		Name        string `json:"group_name"`
		MemberCount *int   `json:"group_member_num"`
	}
	err = decodeJSONResponse(resp.Body, &data, maxJSONResponse)
	expired := err == nil && cmp.Or(data.ErrCode, data.Code) == qqTokenExpired
	if expired || resp.StatusCode == http.StatusUnauthorized {
		b.invalidateToken(ctx, token)
	}
	if err != nil || expired {
		return unavailable, expired
	}
	if cmp.Or(data.ErrCode, data.Code) == 11253 {
		return GroupInfo{Status: "permission_required"}, false
	}
	name := strings.TrimSpace(data.Name)
	if resp.StatusCode != http.StatusOK || data.Code != 0 || data.ErrCode != 0 || data.ID != id || name == "" || len(name) > 512 || (data.MemberCount != nil && *data.MemberCount < 0) {
		return unavailable, false
	}
	return GroupInfo{Status: "available", Name: name, MemberCount: data.MemberCount}, false
}
