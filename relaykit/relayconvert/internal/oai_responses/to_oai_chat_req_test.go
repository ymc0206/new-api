package oairesponses

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/MoeForge/moego/ojson"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/relayconvert/convmeta"
	"github.com/QuantumNous/new-api/relaykit/relayconvert/internal/convdiag"
	relaymedia "github.com/QuantumNous/new-api/relaykit/relayconvert/internal/media"
	kitutil "github.com/QuantumNous/new-api/relaykit/relayconvert/kitutil"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/samber/lo"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestResponsesRequestTrailingAssistantTextOnClaudeAndGemini(t *testing.T) {
	for _, tc := range []struct {
		name        string
		input       string
		wantText    string
		wantTool    bool
		wantOmitted bool
	}{
		{"user then assistant", `[{"role":"user","content":"question"},{"role":"assistant","content":"stale answer"}]`, "question", false, true},
		{"multiple trailing answers", `[{"role":"user","content":"question"},{"role":"assistant","content":"stale answer"},{"role":"assistant","content":"stale suffix"}]`, "question", false, true},
		{"tool result then assistant", `[{"type":"function_call","name":"lookup","call_id":"call-1","arguments":"{}"},{"type":"function_call_output","call_id":"call-1","output":"result"},{"role":"assistant","content":"stale answer"}]`, "result", true, true},
		{"trailing function call", `[{"role":"user","content":"question"},{"role":"assistant","content":"tool explanation"},{"type":"function_call","name":"lookup","call_id":"call-1","arguments":"{}"}]`, "tool explanation", true, false},
		{"assistant without user anchor", `[{"role":"assistant","content":"history"}]`, "history", false, false},
		{"history before latest user", `[{"role":"user","content":"earlier"},{"role":"assistant","content":"history"},{"role":"user","content":"question"}]`, "history", false, false},
	} {
		for _, target := range []string{"claude", "gemini"} {
			t.Run(tc.name+"/"+target, func(t *testing.T) {
				ctx, collector := convdiag.WithCollector(context.Background())
				request := &dto.OpenAIResponsesRequest{Model: "test-model", Input: []byte(tc.input), MaxOutputTokens: kitutil.GetPointer(uint(128))}
				var converted any
				var err error
				if target == "claude" {
					converted, err = OpenAIResponsesRequestToClaudeMessages(ctx, nil, request)
				} else {
					converted, err = OpenAIResponsesRequestToGeminiChat(ctx, request, nil)
				}
				require.NoError(t, err)
				raw, err := kitutil.Marshal(converted)
				require.NoError(t, err)
				assert.Contains(t, string(raw), tc.wantText)
				assert.NotContains(t, string(raw), "stale answer")
				assert.NotContains(t, string(raw), "stale suffix")
				if tc.wantTool {
					assert.Contains(t, string(raw), "lookup")
				}
				if tc.wantOmitted {
					require.Len(t, collector.Diagnostics(), 1)
					assert.Equal(t, "trailing_assistant_omitted", collector.Diagnostics()[0].Code)
					assert.Equal(t, types.ConversionDiagnosticWarning, collector.Diagnostics()[0].Severity)
				} else {
					assert.Empty(t, collector.Diagnostics())
				}
			})
		}
	}
}

func TestResponsesRequestToChatCompletionsRequestInstructionsAndScalarInput(t *testing.T) {
	stream := true
	temperature := 0.0
	topP := 0.9
	maxOutputTokens := uint(128)
	parallelToolCalls := true

	got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model:                "gpt-test",
		Instructions:         mustRawMessage(t, "system rules"),
		Input:                mustRawMessage(t, "hello"),
		Stream:               &stream,
		StreamOptions:        &dto.StreamOptions{IncludeUsage: true},
		MaxOutputTokens:      &maxOutputTokens,
		Temperature:          &temperature,
		TopP:                 &topP,
		User:                 mustRawMessage(t, "user-1"),
		Store:                mustRawMessage(t, false),
		Metadata:             mustRawMessage(t, map[string]any{"trace": "abc"}),
		ParallelToolCalls:    mustRawMessage(t, parallelToolCalls),
		PromptCacheKey:       mustRawMessage(t, "cache-key"),
		PromptCacheOptions:   mustRawMessage(t, map[string]any{"mode": "implicit", "ttl": "30m", "prewarm": false}),
		PromptCacheRetention: mustRawMessage(t, "24h"),
		Reasoning:            &dto.Reasoning{Effort: "medium"},
	})
	require.NoError(t, err)

	assert.Equal(t, "gpt-test", got.Model)
	require.Len(t, got.Messages, 2)
	assert.Equal(t, dto.Message{Role: "system", Content: "system rules"}, got.Messages[0])
	assert.Equal(t, dto.Message{Role: "user", Content: "hello"}, got.Messages[1])
	assert.Same(t, &stream, got.Stream)
	require.NotNil(t, got.StreamOptions)
	assert.True(t, got.StreamOptions.IncludeUsage)
	assert.Equal(t, maxOutputTokens, lo.FromPtr(got.MaxCompletionTokens))
	assert.Equal(t, 0.0, lo.FromPtr(got.Temperature))
	assert.Equal(t, 0.9, lo.FromPtr(got.TopP))
	assert.True(t, lo.FromPtr(got.ParallelTooCalls))
	assert.Equal(t, "cache-key", got.PromptCacheKey)
	encoded, err := kitutil.Marshal(got)
	require.NoError(t, err)
	assert.JSONEq(t, `{"mode":"implicit","ttl":"30m"}`, ojson.GetBytes(encoded, "prompt_cache_options").Raw)
	assert.JSONEq(t, `"24h"`, string(got.PromptCacheRetention))
	assert.Equal(t, "medium", got.ReasoningEffort)
	assert.Equal(t, `"user-1"`, string(got.User))
	assert.Equal(t, `false`, string(got.Store))
	assert.Equal(t, "abc", ojson.GetBytes(got.Metadata, "trace").String())
}

func TestResponsesRequestToChatCompletionsRequestCacheControls(t *testing.T) {
	for _, tc := range []struct {
		name, options, wantOptions, wantError string
	}{
		{name: "absent"},
		{name: "no-op Responses fields", options: `{"prewarm":false,"comparison_response_id":null}`},
		{name: "prewarm cannot become generation", options: `{"prewarm":true}`, wantError: "prompt_cache_options.prewarm"},
		{name: "keep mode when TTL is unsupported", options: `{"mode":"explicit","ttl":"12h"}`, wantOptions: `{"mode":"explicit"}`},
		{name: "malformed comparison", options: `{"comparison_response_id":false}`, wantError: "comparison_response_id"},
		{name: "explicit without breakpoints", options: `{"mode":"explicit"}`, wantOptions: `{"mode":"explicit"}`},
		{name: "malformed prewarm", options: `{"prewarm":"false"}`, wantError: "prompt_cache_options.prewarm"},
		{name: "non-object", options: `[]`, wantError: "prompt_cache_options"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			converted, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
				Model:              "gpt-test",
				Input:              json.RawMessage(`"hello"`),
				PromptCacheOptions: json.RawMessage(tc.options),
			})
			if tc.wantError != "" {
				require.ErrorContains(t, err, tc.wantError)
				assert.Nil(t, converted)
				return
			}
			require.NoError(t, err)
			encoded, err := kitutil.Marshal(converted)
			require.NoError(t, err)
			options := ojson.GetBytes(encoded, "prompt_cache_options")
			if tc.wantOptions == "" {
				assert.False(t, options.Exists())
			} else {
				assert.JSONEq(t, tc.wantOptions, options.Raw)
			}
		})
	}
}

func TestResponsesRequestToChatCompletionsRequestCacheBreakpoints(t *testing.T) {
	for _, tc := range []struct {
		name, request, wantPath string
	}{
		{
			name:     "implicit mode by omission",
			request:  `{"input":[{"role":"user","content":[{"type":"input_text","text":"prefix","prompt_cache_breakpoint":{}}]}]}`,
			wantPath: "input[0].content[0].prompt_cache_breakpoint",
		},
		{
			name:     "implicit mode with instruction blocks",
			request:  `{"prompt_cache_options":{"mode":"implicit"},"input":"hello","instructions":[{"type":"message","role":"developer","content":[{"type":"input_text","text":"prefix","prompt_cache_breakpoint":{}}]}]}`,
			wantPath: "instructions[0].content[0].prompt_cache_breakpoint",
		},
		{
			name:     "invalid lifetime on a function output block",
			request:  `{"prompt_cache_options":{"mode":"explicit"},"input":[{"type":"function_call_output","call_id":"call_1","output":[{"type":"input_text","text":"prefix","prompt_cache_breakpoint":{"mode":"explicit","ttl":"9h"}}]}]}`,
			wantPath: "input[0].output[0].prompt_cache_breakpoint",
		},
		{
			name:     "custom tool output image block",
			request:  `{"input":[{"type":"custom_tool_call_output","call_id":"call_1","output":[{"type":"input_image","image_url":"https://example.test/a.png","prompt_cache_breakpoint":{"ttl":"30m"}}]}]}`,
			wantPath: "input[0].output[0].prompt_cache_breakpoint",
		},
		{
			name:    "text and function parameter names",
			request: `{"instructions":"{\"prompt_cache_breakpoint\":{}}","input":"prompt_cache_breakpoint","tools":[{"type":"function","name":"lookup","parameters":{"type":"object","properties":{"prompt_cache_breakpoint":{"type":"string"}}}}]}`,
		},
		{
			name:     "a refusal is a protocol part but cannot carry a tool output breakpoint",
			request:  `{"input":[{"type":"function_call_output","call_id":"call_1","output":[{"type":"refusal","refusal":"no","prompt_cache_breakpoint":{"mode":"explicit"}}]}]}`,
			wantPath: "input[0].output[0].prompt_cache_breakpoint",
		},
		{
			name:    "arbitrary JSON tool output",
			request: `{"input":[{"type":"function_call_output","call_id":"call_1","output":[{"type":"record","prompt_cache_breakpoint":{}}]}]}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var req dto.OpenAIResponsesRequest
			require.NoError(t, kitutil.Unmarshal([]byte(tc.request), &req))
			req.Model = "gpt-test"
			converted, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &req)
			if tc.wantPath != "" {
				require.ErrorContains(t, err, tc.wantPath)
				assert.Nil(t, converted)
				return
			}
			require.NoError(t, err)
			require.NotEmpty(t, converted.Messages)
			assert.Contains(t, converted.Messages[0].StringContent(), "prompt_cache_breakpoint")
			if len(req.Tools) > 0 {
				tools, err := kitutil.Marshal(converted.Tools)
				require.NoError(t, err)
				assert.Contains(t, string(tools), "prompt_cache_breakpoint")
			}
		})
	}
}

func TestResponsesRequestToChatCompletionsRequestPreservesQwenThinkingBudget(t *testing.T) {
	tests := []struct {
		name   string
		budget json.RawMessage
		want   int64
	}{
		{name: "positive budget", budget: json.RawMessage(`128`), want: 128},
		{name: "zero budget", budget: json.RawMessage(`0`), want: 0},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
				Model:          "qwen-plus",
				Input:          mustRawMessage(t, "hello"),
				EnableThinking: json.RawMessage(`true`),
				ThinkingBudget: tt.budget,
			})
			require.NoError(t, err)
			assert.Equal(t, tt.budget, got.ThinkingBudget)

			encoded, err := kitutil.Marshal(got)
			require.NoError(t, err)

			assert.True(t, ojson.GetBytes(encoded, "enable_thinking").Bool())
			value := ojson.GetBytes(encoded, "thinking_budget")
			assert.True(t, value.Exists())
			assert.Equal(t, tt.want, value.Int())
		})
	}
}

func TestResponsesRequestToChatCompletionsRequestMultimodalInput(t *testing.T) {
	got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model: "gpt-test",
		Input: mustRawMessage(t, []map[string]any{
			{
				"role": "user",
				"content": []map[string]any{
					{"type": "input_text", "text": "look"},
					{"type": "input_image", "image_url": "https://example.test/a.png", "detail": "low"},
					{"type": "input_file", "file_id": "file_1", "filename": "a.txt"},
					{"type": "input_audio", "input_audio": map[string]any{"data": "abc", "format": "wav"}},
					{"type": "input_video", "video_url": map[string]any{"url": "https://example.test/v.mp4"}},
				},
			},
		}),
	})
	require.NoError(t, err)

	require.Len(t, got.Messages, 1)
	assert.Equal(t, "user", got.Messages[0].Role)
	parts := got.Messages[0].ParseContent()
	require.Len(t, parts, 5)
	assert.Equal(t, dto.ContentTypeText, parts[0].Type)
	assert.Equal(t, "look", parts[0].Text)
	assert.Equal(t, dto.ContentTypeImageURL, parts[1].Type)
	assert.Equal(t, "https://example.test/a.png", parts[1].GetImageMedia().Url)
	assert.Equal(t, dto.ContentTypeFile, parts[2].Type)
	assert.Equal(t, "file_1", parts[2].GetFile().FileId)
	assert.Equal(t, dto.ContentTypeInputAudio, parts[3].Type)
	assert.Equal(t, "wav", parts[3].GetInputAudio().Format)
	assert.Equal(t, dto.ContentTypeVideoUrl, parts[4].Type)
	assert.Equal(t, "https://example.test/v.mp4", parts[4].GetVideoUrl().Url)
}

func TestResponsesRequestToChatCompletionsRequestAssistantTextAndFunctionCallCoexist(t *testing.T) {
	got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model: "gpt-test",
		Input: mustRawMessage(t, []map[string]any{
			{
				"role": "assistant",
				"content": []map[string]any{
					{"type": "output_text", "text": "I will call."},
				},
			},
			{
				"type":      "function_call",
				"call_id":   "call_1",
				"name":      "lookup",
				"arguments": map[string]any{"q": "x"},
			},
			{
				"type":    "function_call_output",
				"call_id": "call_1",
				"output":  map[string]any{"ok": true},
			},
		}),
	})
	require.NoError(t, err)

	require.Len(t, got.Messages, 2)
	assert.Equal(t, "assistant", got.Messages[0].Role)
	assert.Equal(t, "I will call.", got.Messages[0].StringContent())
	toolCalls := got.Messages[0].ParseToolCalls()
	require.Len(t, toolCalls, 1)
	assert.Equal(t, "call_1", toolCalls[0].ID)
	assert.Equal(t, "function", toolCalls[0].Type)
	assert.Equal(t, "lookup", toolCalls[0].Function.Name)
	assert.JSONEq(t, `{"q":"x"}`, toolCalls[0].Function.Arguments)
	assert.Equal(t, "tool", got.Messages[1].Role)
	assert.Equal(t, "call_1", got.Messages[1].ToolCallId)
	assert.JSONEq(t, `{"ok":true}`, got.Messages[1].StringContent())
}

func TestResponsesRequestToChatCompletionsRequestOnlyFunctionCallCreatesAssistant(t *testing.T) {
	got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model: "gpt-test",
		Input: mustRawMessage(t, []map[string]any{
			{
				"type":      "function_call",
				"call_id":   "call_1",
				"name":      "lookup",
				"arguments": `{"q":"x"}`,
			},
		}),
	})
	require.NoError(t, err)

	require.Len(t, got.Messages, 1)
	assert.Equal(t, "assistant", got.Messages[0].Role)
	assert.Nil(t, got.Messages[0].Content)
	toolCalls := got.Messages[0].ParseToolCalls()
	require.Len(t, toolCalls, 1)
	assert.Equal(t, `{"q":"x"}`, toolCalls[0].Function.Arguments)
}

func TestResponsesRequestToChatCompletionsRequestToolsToolChoiceAndTextFormat(t *testing.T) {
	got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model: "gpt-test",
		Input: mustRawMessage(t, "hello"),
		Tools: mustRawMessage(t, []map[string]any{
			{
				"type":        "function",
				"name":        "lookup",
				"description": "Lookup data",
				"parameters": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"q": map[string]any{"type": "string"},
					},
				},
			},
		}),
		ToolChoice: mustRawMessage(t, map[string]any{
			"type": "function",
			"name": "lookup",
		}),
		Text: mustRawMessage(t, map[string]any{
			"format": map[string]any{
				"type":   "json_schema",
				"name":   "answer",
				"schema": map[string]any{"type": "object"},
				"strict": true,
			},
		}),
	})
	require.NoError(t, err)

	require.Len(t, got.Tools, 1)
	assert.Equal(t, "function", got.Tools[0].Type)
	assert.Equal(t, "lookup", got.Tools[0].Function.Name)
	assert.Equal(t, "Lookup data", got.Tools[0].Function.Description)
	assert.Equal(t, "object", ojson.GetBytes(got.Tools[0].Function.Parameters, "type").String())
	assert.Equal(t, map[string]any{
		"type": "function",
		"function": map[string]any{
			"name": "lookup",
		},
	}, got.ToolChoice)
	require.NotNil(t, got.ResponseFormat)
	assert.Equal(t, "json_schema", got.ResponseFormat.Type)
	assert.Equal(t, "answer", ojson.GetBytes(got.ResponseFormat.JsonSchema, "name").String())
	assert.True(t, ojson.GetBytes(got.ResponseFormat.JsonSchema, "strict").Bool())
}

func TestResponsesRequestToChatCompletionsRequestEncodesCustomToolHistoryAsFunction(t *testing.T) {
	got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model: "gpt-test",
		Input: mustRawMessage(t, []map[string]any{
			{
				"type":    "custom_tool_call",
				"call_id": "call_custom",
				"name":    "exec",
				"input":   "echo \"hi\" && ls",
			},
			{
				"type":    "custom_tool_call_output",
				"call_id": "call_custom",
				"output":  "hi",
			},
		}),
	})
	require.NoError(t, err)

	require.Len(t, got.Messages, 2)
	toolCalls := got.Messages[0].ParseToolCalls()
	require.Len(t, toolCalls, 1)
	assert.Equal(t, "function", toolCalls[0].Type)
	assert.Equal(t, "call_custom", toolCalls[0].ID)
	assert.Equal(t, "exec", toolCalls[0].Function.Name)
	assert.Equal(t, `echo "hi" && ls`, ojson.Get(toolCalls[0].Function.Arguments, "input").String())
	assert.Empty(t, toolCalls[0].Custom)
	assert.Equal(t, dto.Message{Role: "tool", ToolCallId: "call_custom", Content: "hi"}, got.Messages[1])
}

func TestResponsesRequestToChatCompletionsRequestRejectsNamelessCustomToolCall(t *testing.T) {
	_, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model: "gpt-test",
		Input: mustRawMessage(t, []map[string]any{
			{"type": "custom_tool_call", "call_id": "call_custom", "input": "ls"},
		}),
	})
	require.ErrorContains(t, err, "custom_tool_call item is missing name")
}

func TestResponsesRequestToChatCompletionsRequestRejectsStatefulFields(t *testing.T) {
	tests := []struct {
		name string
		req  *dto.OpenAIResponsesRequest
		want string
	}{
		{
			name: "conversation",
			req:  &dto.OpenAIResponsesRequest{Model: "gpt-test", Conversation: mustRawMessage(t, "conv_1")},
			want: "conversation",
		},
		{
			name: "previous response",
			req:  &dto.OpenAIResponsesRequest{Model: "gpt-test", PreviousResponseID: "resp_1"},
			want: "previous_response_id",
		},
		{
			name: "prompt",
			req:  &dto.OpenAIResponsesRequest{Model: "gpt-test", Prompt: mustRawMessage(t, map[string]any{"id": "pmpt_1"})},
			want: "prompt",
		},
		{
			name: "context management",
			req:  &dto.OpenAIResponsesRequest{Model: "gpt-test", ContextManagement: mustRawMessage(t, map[string]any{"type": "auto"})},
			want: "context_management",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, tt.req)
			require.Error(t, err)
			assert.Contains(t, err.Error(), tt.want)
			assert.Contains(t, err.Error(), "stateful fields")
		})
	}
}

func TestResponsesRequestToChatCompletionsRequestPreservesPenalties(t *testing.T) {
	tests := []struct {
		name          string
		frequencyRaw  json.RawMessage
		frequencyWant *float64
		presenceRaw   json.RawMessage
		presenceWant  *float64
	}{
		{
			name:          "positive values",
			frequencyRaw:  json.RawMessage(`0.5`),
			frequencyWant: lo.ToPtr(0.5),
			presenceRaw:   json.RawMessage(`1.5`),
			presenceWant:  lo.ToPtr(1.5),
		},
		{
			name:          "explicit zero values",
			frequencyRaw:  json.RawMessage(`0.0`),
			frequencyWant: lo.ToPtr(0.0),
			presenceRaw:   json.RawMessage(`0.0`),
			presenceWant:  lo.ToPtr(0.0),
		},
		{
			name:         "unset stays nil",
			frequencyRaw: nil,
			presenceRaw:  nil,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
				Model:            "gpt-test",
				Input:            mustRawMessage(t, "hello"),
				FrequencyPenalty: tt.frequencyRaw,
				PresencePenalty:  tt.presenceRaw,
			})
			require.NoError(t, err)

			assert.Equal(t, tt.frequencyWant, got.FrequencyPenalty)
			assert.Equal(t, tt.presenceWant, got.PresencePenalty)
		})
	}
}

func TestResponsesRequestToChatCompletionsRequestRejectsMalformedPenalty(t *testing.T) {
	_, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model:            "gpt-test",
		Input:            mustRawMessage(t, "hello"),
		FrequencyPenalty: json.RawMessage(`"not-a-number"`),
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "frequency_penalty")
}

func TestResponsesRequestToChatCompletionsRequestToolOutputContentParts(t *testing.T) {
	const dataURL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
	imagePart := map[string]any{"type": "input_image", "image_url": dataURL}

	tests := []struct {
		name        string
		output      any
		wantContent string
		jsonContent bool
		wantMedia   []string
	}{
		{
			name:        "text and image keep text on tool message",
			output:      []any{map[string]any{"type": "input_text", "text": "screenshot taken"}, imagePart},
			wantContent: "screenshot taken",
			wantMedia:   []string{dto.ContentTypeImageURL},
		},
		{
			name:        "image only uses placeholder",
			output:      []any{imagePart},
			wantContent: "[image]",
			wantMedia:   []string{dto.ContentTypeImageURL},
		},
		{
			name:        "mixed media dedupes placeholder labels",
			output:      []any{imagePart, map[string]any{"type": "input_file", "file_id": "file_1"}, imagePart},
			wantContent: "[image] [file]",
			wantMedia:   []string{dto.ContentTypeImageURL, dto.ContentTypeFile, dto.ContentTypeImageURL},
		},
		{
			name: "text parts join with newline",
			output: []any{
				map[string]any{"type": "input_text", "text": "first"},
				map[string]any{"type": "output_text", "text": ""},
				map[string]any{"type": "text", "text": "second"},
			},
			wantContent: "first\nsecond",
		},
		{
			name:        "string passes through",
			output:      "done",
			wantContent: "done",
		},
		{
			name:        "object stays json",
			output:      map[string]any{"ok": true},
			wantContent: `{"ok":true}`,
			jsonContent: true,
		},
		{
			name:        "plain array stays json",
			output:      []any{1, 2},
			wantContent: `[1,2]`,
			jsonContent: true,
		},
		{
			name:        "unknown part keeps whole array",
			output:      []any{imagePart, map[string]any{"type": "refusal", "refusal": "no"}},
			wantContent: `[{"type":"input_image","image_url":"` + dataURL + `"},{"type":"refusal","refusal":"no"}]`,
			jsonContent: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
				Model: "gpt-test",
				Input: mustRawMessage(t, []map[string]any{
					{"type": "function_call", "call_id": "call_1", "name": "view_image", "arguments": "{}"},
					{"type": "function_call_output", "call_id": "call_1", "output": tt.output},
					{"role": "user", "content": "next"},
				}),
			})
			require.NoError(t, err)

			wantLen := 3
			if tt.wantMedia != nil {
				wantLen = 4
			}
			require.Len(t, got.Messages, wantLen)
			assert.Equal(t, "tool", got.Messages[1].Role)
			assert.Equal(t, "call_1", got.Messages[1].ToolCallId)
			if tt.jsonContent {
				assert.JSONEq(t, tt.wantContent, got.Messages[1].StringContent())
			} else {
				assert.Equal(t, tt.wantContent, got.Messages[1].StringContent())
			}
			assert.Equal(t, dto.Message{Role: "user", Content: "next"}, got.Messages[wantLen-1])
			if tt.wantMedia == nil {
				return
			}

			assert.Equal(t, "user", got.Messages[2].Role)
			parts := got.Messages[2].ParseContent()
			require.Len(t, parts, len(tt.wantMedia))
			for i, wantType := range tt.wantMedia {
				assert.Equal(t, wantType, parts[i].Type)
			}
			require.NotNil(t, parts[0].GetImageMedia())
			assert.Equal(t, dataURL, parts[0].GetImageMedia().Url)
		})
	}
}

func TestResponsesRequestToChatCompletionsRequestHoistsToolOutputMediaAfterToolBatch(t *testing.T) {
	const dataURL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
	imageOutput := []any{map[string]any{"type": "input_image", "image_url": dataURL}}

	t.Run("parallel outputs stay contiguous", func(t *testing.T) {
		got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
			Model: "gpt-test",
			Input: mustRawMessage(t, []map[string]any{
				{"type": "function_call", "call_id": "call_1", "name": "screenshot", "arguments": "{}"},
				{"type": "function_call", "call_id": "call_2", "name": "read_file", "arguments": "{}"},
				{"type": "function_call_output", "call_id": "call_1", "output": imageOutput},
				{"type": "reasoning", "summary": []any{map[string]any{"type": "summary_text", "text": "search"}}},
				{"type": "function_call_output", "call_id": "call_2", "output": "file contents"},
				{"role": "user", "content": "what do you see?"},
			}),
		})
		require.NoError(t, err)

		require.Len(t, got.Messages, 5)
		assert.Equal(t, "assistant", got.Messages[0].Role)
		assert.Len(t, got.Messages[0].ParseToolCalls(), 2)
		assert.Equal(t, dto.Message{Role: "tool", ToolCallId: "call_1", Content: "[image]"}, got.Messages[1])
		assert.Equal(t, dto.Message{Role: "tool", ToolCallId: "call_2", Content: "file contents"}, got.Messages[2])
		assert.Equal(t, "user", got.Messages[3].Role)
		parts := got.Messages[3].ParseContent()
		require.Len(t, parts, 1)
		assert.Equal(t, dto.ContentTypeImageURL, parts[0].Type)
		assert.Equal(t, dto.Message{Role: "user", Content: "what do you see?"}, got.Messages[4])
	})

	t.Run("custom tool outputs stay in the same batch", func(t *testing.T) {
		got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
			Model: "gpt-test",
			Input: mustRawMessage(t, []map[string]any{
				{"type": "function_call", "call_id": "call_1", "name": "screenshot", "arguments": "{}"},
				{"type": "custom_tool_call", "call_id": "call_2", "name": "exec", "input": "ls"},
				{"type": "function_call_output", "call_id": "call_1", "output": imageOutput},
				{"type": "custom_tool_call_output", "call_id": "call_2", "output": "file.txt"},
			}),
		})
		require.NoError(t, err)

		require.Len(t, got.Messages, 4)
		assert.Len(t, got.Messages[0].ParseToolCalls(), 2)
		assert.Equal(t, dto.Message{Role: "tool", ToolCallId: "call_1", Content: "[image]"}, got.Messages[1])
		assert.Equal(t, dto.Message{Role: "tool", ToolCallId: "call_2", Content: "file.txt"}, got.Messages[2])
		assert.Equal(t, "user", got.Messages[3].Role)
	})

	t.Run("trailing output flushes media at end of input", func(t *testing.T) {
		got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
			Model: "gpt-test",
			Input: mustRawMessage(t, []map[string]any{
				{"type": "function_call", "call_id": "call_1", "name": "screenshot", "arguments": "{}"},
				{"type": "function_call_output", "call_id": "call_1", "output": imageOutput},
			}),
		})
		require.NoError(t, err)

		require.Len(t, got.Messages, 3)
		assert.Equal(t, dto.Message{Role: "tool", ToolCallId: "call_1", Content: "[image]"}, got.Messages[1])
		assert.Equal(t, "user", got.Messages[2].Role)
		parts := got.Messages[2].ParseContent()
		require.Len(t, parts, 1)
		require.NotNil(t, parts[0].GetImageMedia())
		assert.Equal(t, dataURL, parts[0].GetImageMedia().Url)
	})
}

// useDataURLMediaResolver installs a media resolver that decodes data URLs,
// returns raw base64 with its declared MIME type, and refuses every remote
// URL, as the host resolver does for a blocked download.
func useDataURLMediaResolver(t *testing.T) {
	t.Helper()
	relaymedia.SetMediaResolver(relaymedia.MediaResolver{
		GetBase64Data: func(_ context.Context, source types.FileSource, _ ...string) (string, string, error) {
			if source.IsURL() {
				return "", "", errors.New("download blocked")
			}
			header, data, isDataURL := strings.Cut(source.GetRawData(), ",")
			if !isDataURL {
				return source.GetRawData(), source.(*types.Base64Source).MimeType, nil
			}
			return data, strings.TrimSuffix(strings.TrimPrefix(header, "data:"), ";base64"), nil
		},
	})
	t.Cleanup(func() { relaymedia.SetMediaResolver(relaymedia.MediaResolver{}) })
}

func omittedToolMedia(message string) types.ConversionDiagnostic {
	return types.ConversionDiagnostic{
		Code:     "unsupported_media_type",
		Path:     "input.output",
		Message:  message + "; the part was omitted",
		Severity: types.ConversionDiagnosticError,
	}
}

// toolOutputGeminiTurn converts one call and its output and returns the user
// turn that carries the function response.
func toolOutputGeminiTurn(t *testing.T, ctx context.Context, model string, outputType string, output any) dto.GeminiChatContent {
	t.Helper()
	call := map[string]any{"type": "function_call", "call_id": "call_1", "name": "view", "arguments": "{}"}
	if outputType == "custom_tool_call_output" {
		call = map[string]any{"type": "custom_tool_call", "call_id": "call_1", "name": "view", "input": "screen"}
	}
	got, err := OpenAIResponsesRequestToGeminiChat(ctx, &dto.OpenAIResponsesRequest{
		Model: model,
		Input: mustRawMessage(t, []map[string]any{
			call,
			{"type": outputType, "call_id": "call_1", "output": output},
		}),
	}, &convmeta.Values{})
	require.NoError(t, err)
	require.Len(t, got.Contents, 2)
	assert.Equal(t, "user", got.Contents[1].Role)
	require.NotEmpty(t, got.Contents[1].Parts)
	response := got.Contents[1].Parts[0].FunctionResponse
	require.NotNil(t, response)
	assert.Equal(t, "view", response.Name)
	assert.JSONEq(t, `"call_1"`, string(response.ID))
	return got.Contents[1]
}

func TestOpenAIResponsesRequestToGeminiChatToolOutputContentParts(t *testing.T) {
	useDataURLMediaResolver(t)
	imagePart := map[string]any{"type": "input_image", "image_url": "data:image/png;base64,iVBORw0KGgo="}

	tests := []struct {
		name            string
		output          any
		wantResponse    string
		wantParts       string
		wantDiagnostics []types.ConversionDiagnostic
	}{
		{
			name:         "text and image",
			output:       []any{map[string]any{"type": "input_text", "text": "screenshot captured"}, imagePart},
			wantResponse: `{"content":"screenshot captured"}`,
			wantParts:    `[{"inlineData":{"mimeType":"image/png","data":"iVBORw0KGgo="}}]`,
		},
		{
			name: "text and pdf file",
			output: []any{
				map[string]any{"type": "input_text", "text": "report attached"},
				map[string]any{"type": "input_file", "filename": "report.pdf", "file_data": "data:application/pdf;base64,JVBERi0xLjQ="},
			},
			wantResponse: `{"content":"report attached"}`,
			wantParts:    `[{"inlineData":{"mimeType":"application/pdf","data":"JVBERi0xLjQ="}}]`,
		},
		{
			name:         "image only leaves an empty response object",
			output:       []any{imagePart},
			wantResponse: `{}`,
			wantParts:    `[{"inlineData":{"mimeType":"image/png","data":"iVBORw0KGgo="}}]`,
		},
		{
			name: "unsupported and unloadable media are omitted",
			output: []any{
				map[string]any{"type": "input_text", "text": "two files"},
				map[string]any{"type": "input_file", "file_data": "data:application/zip;base64,UEsDBA=="},
				map[string]any{"type": "input_image", "image_url": "https://example.com/screen.png"},
				imagePart,
			},
			wantResponse: `{"content":"two files"}`,
			wantParts:    `[{"inlineData":{"mimeType":"image/png","data":"iVBORw0KGgo="}}]`,
			wantDiagnostics: []types.ConversionDiagnostic{
				omittedToolMedia("Gemini function responses cannot carry application/zip content"),
				omittedToolMedia("the image could not be loaded"),
			},
		},
		{
			name: "all media omitted names the parts",
			output: []any{
				map[string]any{"type": "input_audio", "input_audio": map[string]any{"data": "UklGRg==", "format": "wav"}},
				map[string]any{"type": "input_file", "file_data": "data:video/mp4;base64,AAAA"},
			},
			wantResponse: `{"content":"[audio] [file]"}`,
			wantDiagnostics: []types.ConversionDiagnostic{
				omittedToolMedia("Gemini function responses cannot carry audio content"),
				omittedToolMedia("Gemini function responses cannot carry video/mp4 content"),
			},
		},
		{
			name: "text parts join with newline",
			output: []any{
				map[string]any{"type": "input_text", "text": "first"},
				map[string]any{"type": "output_text", "text": ""},
				map[string]any{"type": "text", "text": "second"},
			},
			wantResponse: `{"content":"first\nsecond"}`,
		},
		{
			name:         "string is unchanged",
			output:       "15 degrees",
			wantResponse: `{"content":"15 degrees"}`,
		},
		{
			name:         "object is unchanged",
			output:       map[string]any{"ok": true},
			wantResponse: `{"ok":true}`,
		},
		{
			name:         "plain array is unchanged",
			output:       []any{1, 2},
			wantResponse: `{"result":[1,2]}`,
		},
		{
			name:         "unknown part keeps the whole array",
			output:       []any{imagePart, map[string]any{"type": "refusal", "refusal": "no"}},
			wantResponse: `{"result":[{"type":"input_image","image_url":"data:image/png;base64,iVBORw0KGgo="},{"type":"refusal","refusal":"no"}]}`,
		},
	}

	for _, tt := range tests {
		for _, outputType := range []string{"function_call_output", "custom_tool_call_output"} {
			t.Run(tt.name+"/"+outputType, func(t *testing.T) {
				ctx, collector := convdiag.WithCollector(context.Background())
				turn := toolOutputGeminiTurn(t, ctx, "gemini-test", outputType, tt.output)

				require.Len(t, turn.Parts, 1)
				response := turn.Parts[0].FunctionResponse
				gotResponse, err := kitutil.Marshal(response.Response)
				require.NoError(t, err)
				assert.JSONEq(t, tt.wantResponse, string(gotResponse))
				if tt.wantParts == "" {
					assert.Empty(t, response.Parts)
				} else {
					assert.JSONEq(t, tt.wantParts, string(response.Parts))
				}
				assert.Equal(t, tt.wantDiagnostics, collector.Diagnostics())
			})
		}
	}
}

// Gemini 1.x and 2.x do not document multimodal function responses; their
// tool media go into the same user turn as ordinary parts.
func TestOpenAIResponsesRequestToGeminiChatToolOutputMediaOnPreGemini3(t *testing.T) {
	useDataURLMediaResolver(t)
	imagePart := map[string]any{"type": "input_image", "image_url": "data:image/png;base64,iVBORw0KGgo="}

	tests := []struct {
		name            string
		model           string
		output          any
		wantTurn        string
		wantDiagnostics []types.ConversionDiagnostic
	}{
		{
			name:   "text and image",
			model:  "gemini-2.5-flash",
			output: []any{map[string]any{"type": "input_text", "text": "screenshot captured"}, imagePart},
			wantTurn: `[
				{"functionResponse":{"name":"view","response":{"content":"screenshot captured"},"id":"call_1"}},
				{"inlineData":{"mimeType":"image/png","data":"iVBORw0KGgo="}}
			]`,
		},
		{
			name:  "pdf only on a models/ prefixed 1.5 id",
			model: "models/gemini-1.5-pro",
			output: []any{
				map[string]any{"type": "input_file", "file_data": "data:application/pdf;base64,JVBERi0xLjQ="},
			},
			wantTurn: `[
				{"functionResponse":{"name":"view","response":{},"id":"call_1"}},
				{"inlineData":{"mimeType":"application/pdf","data":"JVBERi0xLjQ="}}
			]`,
		},
		{
			name:  "audio and video are carried as ordinary parts",
			model: "gemini-2.0-flash",
			output: []any{
				map[string]any{"type": "input_audio", "input_audio": map[string]any{"data": "UklGRg==", "format": "wav"}},
				map[string]any{"type": "input_file", "file_data": "data:video/mp4;base64,AAAA"},
				map[string]any{"type": "input_file", "file_data": "data:application/zip;base64,UEsDBA=="},
			},
			wantTurn: `[
				{"functionResponse":{"name":"view","response":{},"id":"call_1"}},
				{"inlineData":{"mimeType":"audio/wav","data":"UklGRg=="}},
				{"inlineData":{"mimeType":"video/mp4","data":"AAAA"}}
			]`,
			wantDiagnostics: []types.ConversionDiagnostic{
				omittedToolMedia("Gemini function responses cannot carry application/zip content"),
			},
		},
	}

	for _, tt := range tests {
		for _, outputType := range []string{"function_call_output", "custom_tool_call_output"} {
			t.Run(tt.name+"/"+outputType, func(t *testing.T) {
				ctx, collector := convdiag.WithCollector(context.Background())
				turn := toolOutputGeminiTurn(t, ctx, tt.model, outputType, tt.output)

				gotTurn, err := kitutil.Marshal(turn.Parts)
				require.NoError(t, err)
				assert.JSONEq(t, tt.wantTurn, string(gotTurn))
				assert.Equal(t, tt.wantDiagnostics, collector.Diagnostics())
			})
		}
	}
}

// The Gemini Blob reference lists GIF, AVIF, audio/*, video/* and text
// documents as inline data; ordinary messages carrying them must convert.
func TestOpenAIResponsesRequestToGeminiChatInlineMimeTypes(t *testing.T) {
	useDataURLMediaResolver(t)

	for _, mimeType := range []string{"image/gif", "image/avif", "audio/ogg", "video/webm", "text/markdown"} {
		t.Run(mimeType, func(t *testing.T) {
			got, err := OpenAIResponsesRequestToGeminiChat(context.Background(), &dto.OpenAIResponsesRequest{
				Model: "gemini-test",
				Input: mustRawMessage(t, []map[string]any{{"role": "user", "content": []any{
					map[string]any{"type": "input_file", "file_data": "data:" + mimeType + ";base64,AAAA"},
				}}}),
			}, &convmeta.Values{})
			require.NoError(t, err)
			require.Len(t, got.Contents, 1)
			assert.Equal(t, []dto.GeminiPart{{InlineData: &dto.GeminiInlineData{MimeType: mimeType, Data: "AAAA"}}}, got.Contents[0].Parts)
		})
	}

	_, err := OpenAIResponsesRequestToGeminiChat(context.Background(), &dto.OpenAIResponsesRequest{
		Model: "gemini-test",
		Input: mustRawMessage(t, []map[string]any{{"role": "user", "content": []any{
			map[string]any{"type": "input_file", "file_data": "data:application/zip;base64,UEsDBA=="},
		}}}),
	}, &convmeta.Values{})
	require.ErrorContains(t, err, "mime type is not supported by Gemini: 'application/zip'")
}

func TestOpenAIResponsesRequestToGeminiChatKeepsParallelToolOutputsInOrder(t *testing.T) {
	useDataURLMediaResolver(t)
	input := []map[string]any{
		{"type": "function_call", "call_id": "call_1", "name": "screenshot", "arguments": "{}"},
		{"type": "function_call", "call_id": "call_2", "name": "read_file", "arguments": `{"path":"note.txt"}`},
		{"type": "function_call", "call_id": "call_3", "name": "logo", "arguments": "{}"},
		{"type": "function_call_output", "call_id": "call_1", "output": []any{
			map[string]any{"type": "input_text", "text": "screenshot captured"},
			map[string]any{"type": "input_image", "image_url": "data:image/png;base64,iVBORw0KGgo="},
		}},
		{"type": "function_call_output", "call_id": "call_2", "output": "file contents"},
		{"type": "function_call_output", "call_id": "call_3", "output": []any{
			map[string]any{"type": "input_image", "image_url": "data:image/webp;base64,UklGRg=="},
		}},
		{"role": "user", "content": "what now?"},
	}
	calls := `{"role":"model","parts":[
		{"functionCall":{"id":"call_1","name":"screenshot","args":{}}},
		{"functionCall":{"id":"call_2","name":"read_file","args":{"path":"note.txt"}}},
		{"functionCall":{"id":"call_3","name":"logo","args":{}}}
	]}`

	tests := []struct {
		name         string
		info         *convmeta.Values
		wantContents string
	}{
		{
			name: "media inside function responses",
			info: &convmeta.Values{},
			wantContents: `[` + calls + `,
				{"role":"user","parts":[
					{"functionResponse":{"name":"screenshot","response":{"content":"screenshot captured"},
						"parts":[{"inlineData":{"mimeType":"image/png","data":"iVBORw0KGgo="}}],"id":"call_1"}},
					{"functionResponse":{"name":"read_file","response":{"content":"file contents"},"id":"call_2"}},
					{"functionResponse":{"name":"logo","response":{},
						"parts":[{"inlineData":{"mimeType":"image/webp","data":"UklGRg=="}}],"id":"call_3"}}
				]},
				{"role":"user","parts":[{"text":"what now?"}]}
			]`,
		},
		{
			name: "media after all function responses on the mapped 2.5 upstream",
			info: &convmeta.Values{ChannelMetaAttached: true, UpstreamModelName: "gemini-2.5-flash"},
			wantContents: `[` + calls + `,
				{"role":"user","parts":[
					{"functionResponse":{"name":"screenshot","response":{"content":"screenshot captured"},"id":"call_1"}},
					{"functionResponse":{"name":"read_file","response":{"content":"file contents"},"id":"call_2"}},
					{"functionResponse":{"name":"logo","response":{},"id":"call_3"}},
					{"inlineData":{"mimeType":"image/png","data":"iVBORw0KGgo="}},
					{"inlineData":{"mimeType":"image/webp","data":"UklGRg=="}}
				]},
				{"role":"user","parts":[{"text":"what now?"}]}
			]`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := OpenAIResponsesRequestToGeminiChat(context.Background(), &dto.OpenAIResponsesRequest{
				Model: "gemini-client-alias",
				Input: mustRawMessage(t, input),
			}, tt.info)
			require.NoError(t, err)

			gotContents, err := kitutil.Marshal(got.Contents)
			require.NoError(t, err)
			assert.JSONEq(t, tt.wantContents, string(gotContents))
		})
	}
}

func mustRawMessage(t *testing.T, value any) []byte {
	t.Helper()
	raw, err := kitutil.Marshal(value)
	require.NoError(t, err)
	return raw
}

func TestResponsesRequestToChatCompletionsRequestSkipsNonMessageItems(t *testing.T) {
	got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model: "gpt-test",
		Input: mustRawMessage(t, []map[string]any{
			{"type": "reasoning", "summary": []any{}},
			{"type": "item_reference", "id": "item_1"},
			{"type": "web_search_call", "action": map[string]any{"query": "x"}},
			{"type": "message", "role": "user", "content": "hello"},
			{"type": "function_call", "call_id": "call_1", "name": "lookup", "arguments": "{}"},
			{"type": "custom_tool_call", "call_id": "call_2", "name": "read", "input": "file"},
			{"type": "function_call_output", "call_id": "call_1", "output": "result"},
			{"type": "custom_tool_call_output", "call_id": "call_2", "output": "custom-result"},
		}),
	})
	require.NoError(t, err)

	require.Len(t, got.Messages, 4)
	assert.Equal(t, "user", got.Messages[0].Role)
	assert.Equal(t, "hello", got.Messages[0].StringContent())

	assert.Equal(t, "assistant", got.Messages[1].Role)
	toolCalls := got.Messages[1].ParseToolCalls()
	require.Len(t, toolCalls, 2)
	assert.Equal(t, "lookup", toolCalls[0].Function.Name)

	assert.Equal(t, "tool", got.Messages[2].Role)
	assert.Equal(t, "call_1", got.Messages[2].ToolCallId)

	assert.Equal(t, "tool", got.Messages[3].Role)
	assert.Equal(t, "call_2", got.Messages[3].ToolCallId)
	assert.Equal(t, "custom-result", got.Messages[3].StringContent())
}

func TestResponsesToolReasoningStaysWithItsAssistantTurn(t *testing.T) {
	got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model: "gpt-test",
		Input: mustRawMessage(t, []map[string]any{
			{"type": "reasoning", "summary": []any{map[string]any{"type": "summary_text", "text": "lookup plan"}}},
			{"role": "assistant", "content": "Looking up"},
			{"type": "function_call", "call_id": "call_1", "name": "lookup", "arguments": "{}"},
			{"type": "reasoning", "content": []any{map[string]any{"type": "reasoning_text", "text": "read plan"}}},
			{"type": "custom_tool_call", "call_id": "call_2", "name": "read", "input": "data"},
			{"type": "function_call_output", "call_id": "call_1", "output": "found"},
			{"type": "custom_tool_call_output", "call_id": "call_2", "output": "done"},
			{"type": "reasoning", "content": []any{map[string]any{"type": "reasoning_text", "text": "previous turn"}}},
			{"role": "assistant", "content": "All done"},
			{"role": "user", "content": "Next"},
			{"type": "reasoning", "encrypted_content": "opaque"},
			{"type": "function_call", "call_id": "call_3", "name": "other", "arguments": "{}"},
		}),
	})
	require.NoError(t, err)
	require.Len(t, got.Messages, 6)
	assert.Equal(t, "Looking up", got.Messages[0].StringContent())
	assert.Equal(t, "lookup plan\n\nread plan", got.Messages[0].GetReasoningContent())
	assert.Len(t, got.Messages[0].ParseToolCalls(), 2)
	assert.Equal(t, "Next", got.Messages[4].StringContent())
	assert.Nil(t, got.Messages[5].ReasoningContent)
}

func TestResponsesToolReasoningPrefersInlineText(t *testing.T) {
	got, err := ResponsesRequestToChatCompletionsRequest(context.Background(), nil, &dto.OpenAIResponsesRequest{
		Model: "gpt-test",
		Input: mustRawMessage(t, []map[string]any{
			{"type": "reasoning", "summary": []any{map[string]any{"type": "summary_text", "text": "brief"}}},
			{"type": "custom_tool_call", "call_id": "call_1", "name": "read", "input": "file", "reasoning_content": "explicit"},
			{"type": "function_call", "call_id": "call_2", "name": "lookup", "arguments": "{}", "reasoning_content": "explicit"},
			{"type": "function_call", "call_id": "call_3", "name": "lookup", "arguments": "{}"},
		}),
	})
	require.NoError(t, err)
	require.Len(t, got.Messages, 1)
	assert.Equal(t, "explicit", got.Messages[0].GetReasoningContent())
}
