package qqbot

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"strings"
	"time"

	_ "golang.org/x/image/webp"
)

var (
	errUnsupportedQuestion = errors.New("unsupported QQ bot question")
	chatImageSlots         = make(chan struct{}, 2)
)

// Fetch only signed QQ attachments. Inline the image bytes so the model
// provider never sees QQ's temporary download URL or its credentials.
func (b *Bot) chatImage(ctx context.Context, address string, remaining int64) ([]byte, string, error) {
	if !strings.Contains(address, "://") {
		address = "https://" + strings.TrimPrefix(address, "//")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil || req.URL.Scheme != "https" || req.URL.User != nil {
		return nil, "", errUnsupportedQuestion
	}
	switch strings.ToLower(req.URL.Host) {
	case "multimedia.nt.qq.com.cn", "multimedia.nt.qq.com", "gchat.qpic.cn":
	default:
		return nil, "", errUnsupportedQuestion
	}
	resp, err := b.imageClient.Do(req)
	if err != nil {
		return nil, "", errUnsupportedQuestion
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ContentLength > remaining {
		return nil, "", errUnsupportedQuestion
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, remaining+1))
	if err != nil || int64(len(data)) > remaining {
		return nil, "", errUnsupportedQuestion
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || max(cfg.Width, cfg.Height) > 8192 || cfg.Width*cfg.Height > 12_000_000 {
		return nil, "", errUnsupportedQuestion
	}
	switch format {
	case "jpeg", "png", "gif", "webp":
		return data, "image/" + format, nil
	default:
		return nil, "", errUnsupportedQuestion
	}
}

func (b *Bot) multimodalContent(ctx context.Context, text string, urls []string) ([]map[string]any, error) {
	if len(urls) > 4 {
		return nil, errUnsupportedQuestion
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	remaining := int64(6 << 20)
	parts := make([]map[string]any, 0, len(urls)+1)
	for _, address := range urls {
		data, mime, err := b.chatImage(ctx, address, remaining)
		if err != nil {
			return nil, err
		}
		remaining -= int64(len(data))
		encoded := base64.StdEncoding.EncodeToString(data)
		switch b.chatProtocol {
		case ChatProtocolMessages:
			parts = append(parts, map[string]any{"type": "image", "source": map[string]string{
				"type": "base64", "media_type": mime, "data": encoded,
			}})
		case ChatProtocolResponses:
			parts = append(parts, map[string]any{"type": "input_image", "image_url": "data:" + mime + ";base64," + encoded})
		default:
			parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": "data:" + mime + ";base64," + encoded}})
		}
	}
	if text == "" {
		text = "请简要说明图片内容。如果有报错，请解释原因和可行的排查步骤。"
	}
	textType := "text"
	if b.chatProtocol == ChatProtocolResponses {
		textType = "input_text"
	}
	return append(parts, map[string]any{"type": textType, "text": text}), nil
}
