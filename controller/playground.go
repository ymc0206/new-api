package controller

import (
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/types"

	"github.com/MoeForge/moego/ojson"
	"github.com/gin-gonic/gin"
)

func Playground(c *gin.Context, relayFormat types.RelayFormat) {
	var newAPIError *types.NewAPIError

	defer func() {
		if newAPIError != nil {
			c.JSON(newAPIError.StatusCode, gin.H{
				"error": newAPIError.ToOpenAIError(common.UpstreamAddresses(c)...),
			})
		}
	}()

	useAccessToken := c.GetBool("use_access_token")
	if useAccessToken {
		newAPIError = types.NewError(errors.New(i18n.T(c, i18n.MsgRelayAccessTokenUnsupported)), types.ErrorCodeAccessDenied, types.ErrOptionWithSkipRetry())
		return
	}

	userId := c.GetInt("id")
	usingGroup := common.GetContextKeyString(c, constant.ContextKeyUsingGroup)

	// Write user context to ensure acceptUnsetRatio is available
	userCache, err := model.GetUserCache(userId)
	if err != nil {
		newAPIError = types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
		return
	}
	userCache.WriteContext(c)

	tempToken := &model.Token{
		UserId: userId,
		Name:   fmt.Sprintf("playground-%s", usingGroup),
		Group:  usingGroup,
	}
	_ = middleware.SetupContextForToken(c, tempToken)

	if c.ContentType() == gin.MIMEJSON {
		if err := stripPlaygroundGroup(c); err != nil {
			newAPIError = types.NewErrorWithStatusCode(err, types.ErrorCodeInvalidRequest, http.StatusBadRequest, types.ErrOptionWithSkipRetry())
			return
		}
	}
	Relay(c, relayFormat)
}

// Distribute has already checked the group and selected the channel. Remove
// this local routing field before Relay reads or replays the JSON, including
// when a retry switches to a channel with body passthrough enabled.
func stripPlaygroundGroup(c *gin.Context) error {
	storage, err := common.GetBodyStorage(c)
	if err != nil {
		return err
	}
	body, err := storage.Bytes()
	if err != nil {
		return err
	}
	clean, err := ojson.DeleteBytes(body, "group")
	if err != nil {
		return err
	}
	if len(clean) == len(body) {
		return nil
	}
	if ojson.GetBytesNoCopy(clean, "group").Exists() {
		return errors.New("group must be provided once")
	}
	replacement, err := common.CreateBodyStorage(clean)
	if err != nil {
		return err
	}
	common.CleanupBodyStorage(c)
	c.Set(common.KeyBodyStorage, replacement)
	c.Set(common.KeyRequestBody, nil)
	c.Request.Body = io.NopCloser(replacement)
	c.Request.ContentLength = replacement.Size()
	c.Request.Header.Del("Content-Length")
	c.Request.GetBody = replacement.NewReader
	return nil
}
