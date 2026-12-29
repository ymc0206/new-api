package qqbot

import (
	"context"
	"maps"
	"regexp"
	"slices"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
)

// The enclosing Bot is replaced when the app, model or settings change.
// A group member's OpenID is meaningful only within this app and group.
type chatIdentity struct{ group, member string }

// Only locally resolved public names can be reused by a short follow-up.
// They are rechecked against the current guest catalog on every query.
type statusSubject struct {
	model, group string
	overview     bool
	page         int
	choices      []string
}

type chatTurn struct {
	question, answer string
	subject          statusSubject
}
type conversation struct {
	turns          []chatTurn
	failedStatus   *statusSubject // Never sent to the model.
	expires        time.Time
	request        string // local reference only, never serialized into model input
	requestExpires time.Time
	lastLookup     bool // A request ID supersedes the last public status for retries.
}
type chatHistory struct {
	mu      sync.Mutex
	entries map[chatIdentity]conversation
	active  map[context.Context]pendingReply
}

type pendingReply struct {
	key    chatIdentity
	cancel context.CancelFunc
}

// Only jobs currently being processed are tracked here. Clearing a conversation
// also cancels in-flight answers, even if its first reply hasn't arrived yet.
func (b *Bot) beginReply(parent context.Context, event groupMessage) (context.Context, func()) {
	ctx, cancel := context.WithCancel(parent)
	h := &b.history
	h.mu.Lock()
	if h.active == nil {
		h.active = make(map[context.Context]pendingReply)
	}
	h.active[ctx] = pendingReply{key: chatIdentity{event.GroupID, event.Author.OpenID}, cancel: cancel}
	h.mu.Unlock()
	return ctx, func() {
		cancel()
		h.mu.Lock()
		delete(h.active, ctx)
		h.mu.Unlock()
	}
}

const conversationTTL = 15 * time.Minute

var personalText = regexp.MustCompile(`(?i)[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b1[3-9][0-9]{9}\b`)

func safeChatText(text string) bool {
	return !credentialText.MatchString(text) && !requestID.MatchString(text) && !personalText.MatchString(text) && common.MaskSensitiveInfo(text) == text
}

func (b *Bot) conversation(event groupMessage) conversation {
	h := &b.history
	h.mu.Lock()
	defer h.mu.Unlock()
	now := b.now()
	c := h.entries[chatIdentity{event.GroupID, event.Author.OpenID}]
	if !now.Before(c.expires) {
		return conversation{}
	}
	if !now.Before(c.requestExpires) {
		c.request = ""
	}
	c.turns = slices.Clone(c.turns)
	return c
}

// Keep only bounded, plain dialogue. Images, QQ URLs, account commands,
// tool payloads and raw logs are never part of the transcript.
func (b *Bot) remember(ctx context.Context, event groupMessage, turn chatTurn, id string, delivered bool) {
	if event.Private || event.Author.OpenID == "" || b.chatModel == "" || (!event.Mentioned && id == "") {
		return
	}
	if _, ok := b.groups[event.GroupID]; !ok {
		return
	}
	if !delivered && !turn.subject.overview && turn.subject.group == "" && turn.subject.model == "" {
		return
	}
	if delivered && id == "" && (len(turn.question) > 2048 || len(turn.answer) > 4096 || turn.question == "" || turn.answer == "" || !safeChatText(turn.question) || !safeChatText(turn.answer)) {
		return
	}
	h := &b.history
	h.mu.Lock()
	defer h.mu.Unlock()
	if ctx.Err() != nil {
		return
	}
	now := b.now()
	if h.entries == nil {
		h.entries = make(map[chatIdentity]conversation)
	}
	maps.DeleteFunc(h.entries, func(_ chatIdentity, c conversation) bool { return !now.Before(c.expires) })
	key := chatIdentity{event.GroupID, event.Author.OpenID}
	c, exists := h.entries[key]
	if !exists && len(h.entries) >= 512 {
		var oldest chatIdentity
		for k, v := range h.entries {
			if oldest.group == "" || v.expires.Before(h.entries[oldest].expires) {
				oldest = k
			}
		}
		delete(h.entries, oldest)
	}
	c.expires = now.Add(conversationTTL)
	c.failedStatus = nil
	c.lastLookup = id != ""
	if !delivered {
		// Keep only the public query target so an explicit retry can fetch fresh data.
		subject := turn.subject
		c.failedStatus = &subject
	} else if id != "" {
		c.request = id
		c.requestExpires = c.expires
	} else {
		if len(c.turns) >= 6 {
			c.turns = slices.Clone(c.turns[len(c.turns)-5:])
		}
		c.turns = append(c.turns, turn)
	}
	h.entries[key] = c
}

func (b *Bot) clearConversation(event groupMessage) {
	b.history.mu.Lock()
	defer b.history.mu.Unlock()
	key := chatIdentity{event.GroupID, event.Author.OpenID}
	delete(b.history.entries, key)
	for _, job := range b.history.active {
		if job.key == key {
			job.cancel()
		}
	}
}

func (c conversation) messages() []map[string]any {
	messages := make([]map[string]any, 0, len(c.turns)*2+2)
	for _, turn := range c.turns {
		messages = append(messages, map[string]any{"role": "user", "content": turn.question}, map[string]any{"role": "assistant", "content": turn.answer})
	}
	return messages
}
