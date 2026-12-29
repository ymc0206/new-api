package openai

import (
	"fmt"
	"io"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"

	"github.com/MoeForge/moego/ojson"
	"github.com/gin-gonic/gin"
)

// Only a fully decoded response can establish a terminal status. A response
// may carry both a cancellation status and a typed upstream error.
func decodeResponsesResponse(info *relaycommon.RelayInfo, statusCode int, body []byte) (*dto.OpenAIResponsesResponse, *types.NewAPIError) {
	info.ObserveActualResponseModel(body)
	var response dto.OpenAIResponsesResponse
	if err := common.Unmarshal(body, &response); err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
	}
	if upstream := response.GetOpenAIError(); upstream != nil && upstream.Type != "" {
		return &response, types.WithOpenAIError(*upstream, statusCode)
	}
	service.ObserveResponsesJSON(info, &response, body)
	return &response, nil
}

func OaiResponsesHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	defer service.CloseResponseBodyGracefully(resp)

	// read response body
	responseBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeReadResponseBodyFailed, http.StatusInternalServerError)
	}
	responsesResponse, apiErr := decodeResponsesResponse(info, resp.StatusCode, responseBody)
	if apiErr != nil {
		return nil, apiErr
	}
	responseBody = rewriteSGLangResponsesCreatedAt(info, responseBody, "created_at", responsesResponse.CreatedAt)

	// 写入新的 response body
	service.IOCopyBytesGracefully(c, resp, responseBody)

	return info.Generation.Usage, nil
}

func OaiResponsesStreamHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	if resp == nil || resp.Body == nil {
		logger.LogError(c, common.LogText("invalid response or response body"))
		return nil, types.NewError(fmt.Errorf("invalid response"), types.ErrorCodeBadResponse)
	}

	defer service.CloseResponseBodyGracefully(resp)

	accumulator := service.NewResponsesUsageAccumulator(info)
	var filter *responsesBlankMessageFilter
	if info.ChannelMeta != nil && resp.StatusCode == http.StatusOK &&
		c.Request.Method == http.MethodPost && c.Request.URL.Path == "/v1/responses" &&
		info.ChannelOtherSettings.FilterBlankResponsesMessages {
		filter = &responsesBlankMessageFilter{}
	}
	writeFrame := func(frame responsesSSEFrame) error {
		return helper.ResponseChunkData(c, dto.ResponsesStreamResponse{Type: frame.event}, frame.data)
	}

	helper.StreamScannerHandler(c, resp, info, func(data string, sr *helper.StreamResult) {
		info.ObserveActualResponseModel(common.StringToByteSlice(data))

		// 检查当前数据是否包含 completed 状态和 usage 信息
		streamResponse, err := accumulator.Decode(data)
		if err != nil {
			logger.LogError(c, common.LogText("failed to unmarshal stream response: %s", err.Error()))
			sr.Error(err)
			return
		}
		if streamResponse.Response != nil {
			data = string(rewriteSGLangResponsesCreatedAt(info, []byte(data), "response.created_at", streamResponse.Response.CreatedAt))
		}
		frame := responsesSSEFrame{event: streamResponse.Type, data: data}
		if filter == nil {
			err = writeFrame(frame)
		} else {
			err = filter.forward(*streamResponse, frame, writeFrame)
		}
		if err != nil {
			sr.Stop(err)
			return
		}
		if (streamResponse.Type == "response.completed" || streamResponse.Type == "response.done") &&
			streamResponse.Response != nil && info.StreamStatus.ResponseOutcome() == string(relaycommon.ResponseOutcomeCompleted) {
			sr.Done()
		}
	}, helper.WithFirstResponsePredicate(helper.HasResponsesOutput))
	if filter != nil && len(filter.pending) > 0 && c.Request.Context().Err() == nil {
		// A stream that ended before confirming the item must retain its frames.
		if err := filter.flush(writeFrame); err != nil {
			info.StreamStatus.SetEndReason(relaycommon.StreamEndReasonHandlerStop, err)
			info.StreamStatus.RecordError(err.Error())
		}
	}

	common.SetContextKey(c, constant.ContextKeyResponseStreamStatus, info.StreamStatus)
	info.StreamStatus.RequireTerminal()
	return accumulator.Finish(), nil
}

func rewriteSGLangResponsesCreatedAt(info *relaycommon.RelayInfo, payload []byte, path string, createdAt dto.IntValue) []byte {
	if info.GetChannelType() != constant.ChannelTypeSGLang {
		return payload
	}
	if !ojson.GetBytes(payload, path).Exists() {
		return payload
	}
	patched, err := ojson.SetBytes(payload, path, int(createdAt))
	if err != nil {
		return payload
	}
	return patched
}
