package model

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

const (
	QQBotIdentityProvider = "qq_bot"
	qqBotBindingPurpose   = "qq_bot_bind"
	qqBotGroupBindPurpose = "qq_bot_group_bind"
	qqBotGroupProvider    = "qqbotg-"
	qqBotTargetBind       = "qq_bot_target_bind"
	qqBotGroupChallenge   = "qq_bot_group_challenge"
	qqBotGroupReceipt     = "qq_bot_group_receipt"
)

type qqBotTargetBinding struct {
	PrivateSubject string
	GroupID        string
	MemberSubject  string
	AccountHash    string
}

// BeginQQBotBinding never looks an account up from chat. The selector is
// matched against the reauthenticated account when the website confirms it.
func BeginQQBotBinding(appID, privateID, account string, group bool) (string, error) {
	binding := qqBotTargetBinding{
		PrivateSubject: qqBotIdentitySubject(appID, privateID),
		AccountHash:    authFlowTokenHash("qq-bot-account:" + account),
	}
	purpose, ttl := qqBotTargetBind, 15*time.Minute
	if group {
		purpose, ttl = qqBotGroupChallenge, 5*time.Minute
	}
	return createQQBotTargetFlow(DB, appID, purpose, binding, time.Now().Add(ttl))
}

func createQQBotTargetFlow(tx *gorm.DB, appID, purpose string, binding qqBotTargetBinding, expiry time.Time) (string, error) {
	payload, err := common.Marshal(binding)
	if err != nil {
		return "", err
	}
	token, _, err := createAuthFlowWithTx(tx, AuthFlowCreate{
		Purpose: purpose, Provider: qqBotIdentitySubject(appID, ""), Intent: AuthFlowIntentBind,
		Payload: string(payload), ExpiresAt: expiry,
	})
	return token, err
}

// QQBotGroupBindingReceipt records the signed group sender. The receipt
// requires confirmation from the private sender before it can create a web code.
func QQBotGroupBindingReceipt(reference, appID, groupID, memberID string) (string, error) {
	flow, err := GetAuthFlow(reference, AuthFlowMatch{
		Purpose: qqBotGroupChallenge, Provider: qqBotIdentitySubject(appID, ""), Intent: AuthFlowIntentBind,
	})
	if err != nil {
		return "", err
	}
	var binding qqBotTargetBinding
	if err := common.UnmarshalJsonStr(flow.Payload, &binding); err != nil {
		return "", err
	}
	binding.GroupID = groupID
	binding.MemberSubject = qqBotIdentitySubject(appID, groupID+"\x00"+memberID)
	return createQQBotTargetFlow(DB, appID, qqBotGroupReceipt, binding, flow.ExpiresAt)
}

func ConfirmQQBotGroupBindingReceipt(receipt, appID, privateID string, groups map[string]struct{}) (string, error) {
	var code string
	_, err := ConsumeAuthFlowWithAction(receipt, AuthFlowMatch{
		Purpose: qqBotGroupReceipt, Provider: qqBotIdentitySubject(appID, ""), Intent: AuthFlowIntentBind,
	}, func(tx *gorm.DB, flow *AuthFlow) error {
		var binding qqBotTargetBinding
		if common.UnmarshalJsonStr(flow.Payload, &binding) != nil ||
			binding.PrivateSubject != qqBotIdentitySubject(appID, privateID) {
			return ErrAuthFlowInvalid
		}
		if _, allowed := groups[binding.GroupID]; !allowed {
			return ErrAuthFlowInvalid
		}
		var err error
		code, err = createQQBotTargetFlow(tx, appID, qqBotTargetBind, binding, time.Now().Add(15*time.Minute))
		return err
	})
	return code, err
}

func BindQQBotTargetIdentity(token, appID string, identity AuthSessionIdentity, groups map[string]struct{}) error {
	_, err := ConsumeAuthFlowWithAction(token, AuthFlowMatch{
		Purpose: qqBotTargetBind, Provider: qqBotIdentitySubject(appID, ""), Intent: AuthFlowIntentBind,
	}, func(tx *gorm.DB, flow *AuthFlow) error {
		var binding qqBotTargetBinding
		if common.UnmarshalJsonStr(flow.Payload, &binding) != nil {
			return ErrAuthFlowInvalid
		}
		if err := ValidateAuthSessionWithTx(tx, identity); err != nil {
			return err
		}
		var user User
		if err := tx.Select("username").First(&user, identity.UserID).Error; err != nil {
			return err
		}
		if !flow.ExpiresAt.After(time.Now()) ||
			(binding.AccountHash != authFlowTokenHash("qq-bot-account:id:"+strconv.Itoa(identity.UserID)) &&
				binding.AccountHash != authFlowTokenHash("qq-bot-account:name:"+strings.TrimSpace(user.Username))) {
			return ErrAuthFlowInvalid
		}
		if binding.GroupID == "" {
			return ClaimExternalIdentityWithTx(tx, QQBotIdentityProvider, binding.PrivateSubject, identity.UserID)
		}
		if _, allowed := groups[binding.GroupID]; !allowed {
			return ErrAuthFlowInvalid
		}
		return ClaimExternalIdentityWithTx(tx, qqBotGroupIdentityProvider(appID, binding.GroupID), binding.MemberSubject, identity.UserID)
	})
	return err
}

type QQBotAdmission struct {
	Username string
	Email    string
	ID       int
}

// Admission never claims an identity. An ID must be corroborated and every
// supplied field must match the same active account.
func QQBotAdmissionEligible(ctx context.Context, answer QQBotAdmission) (bool, error) {
	if answer.Username == "" && (answer.ID <= 0 || answer.Email == "") {
		return false, nil
	}
	query := DB.WithContext(ctx).Select("id", "username", "email").Where("status = ?", common.UserStatusEnabled)
	if answer.ID > 0 {
		query = query.Where("id = ?", answer.ID)
	} else {
		query = query.Where("username = ?", answer.Username)
	}
	var user User
	result := query.Limit(1).Find(&user)
	if result.Error != nil || result.RowsAffected != 1 {
		return false, result.Error
	}
	return (answer.Username == "" || user.Username == answer.Username) &&
		(answer.Email == "" || NormalizeEmail(user.Email) == answer.Email), nil
}

func qqBotIdentitySubject(appID, openID string) string {
	digest := sha256.Sum256([]byte(appID + "\x00" + openID))
	return hex.EncodeToString(digest[:])
}

func qqBotGroupIdentityProvider(appID, groupID string) string {
	return qqBotGroupProvider + qqBotIdentitySubject(appID, groupID)[:25]
}

type qqBotGroupBinding struct {
	GroupID   string
	Subject   string
	EmailHash string
}

func CreateQQBotGroupBindingCode(appID, groupID, memberID string, user *User) (string, error) {
	payload, err := common.Marshal(qqBotGroupBinding{
		GroupID: groupID, Subject: qqBotIdentitySubject(appID, groupID+"\x00"+memberID),
		EmailHash: qqBotIdentitySubject(appID, NormalizeEmail(user.Email)),
	})
	if err != nil {
		return "", err
	}
	token, _, err := CreateAuthFlow(AuthFlowCreate{
		Purpose: qqBotGroupBindPurpose, Provider: qqBotIdentitySubject(appID, ""), Intent: AuthFlowIntentBind,
		UserId: user.Id, Payload: string(payload), ExpiresAt: time.Now().Add(5 * time.Minute),
	})
	return token, err
}

func BindQQBotGroupIdentity(token, appID string, identity AuthSessionIdentity, groups map[string]struct{}) error {
	_, err := ConsumeAuthFlowWithAction(token, AuthFlowMatch{
		Purpose: qqBotGroupBindPurpose, Provider: qqBotIdentitySubject(appID, ""), Intent: AuthFlowIntentBind, UserId: identity.UserID,
	}, func(tx *gorm.DB, flow *AuthFlow) error {
		var binding qqBotGroupBinding
		if common.UnmarshalJsonStr(flow.Payload, &binding) != nil {
			return ErrAuthFlowInvalid
		}
		if _, allowed := groups[binding.GroupID]; !allowed {
			return ErrAuthFlowInvalid
		}
		if err := ValidateAuthSessionWithTx(tx, identity); err != nil {
			return err
		}
		var user User
		if err := tx.Select("email").First(&user, identity.UserID).Error; err != nil {
			return err
		}
		if NormalizeEmail(user.Email) == "" ||
			qqBotIdentitySubject(appID, NormalizeEmail(user.Email)) != binding.EmailHash ||
			!flow.ExpiresAt.After(time.Now()) {
			return ErrAuthFlowInvalid
		}
		return ClaimExternalIdentityWithTx(tx, qqBotGroupIdentityProvider(appID, binding.GroupID), binding.Subject, identity.UserID)
	})
	return err
}

func CreateQQBotBindingCode(appID, openID string) (string, error) {
	token, _, err := CreateAuthFlow(AuthFlowCreate{
		Purpose: qqBotBindingPurpose, Provider: qqBotIdentitySubject(appID, ""), Intent: AuthFlowIntentBind,
		Payload: qqBotIdentitySubject(appID, openID), ExpiresAt: time.Now().Add(5 * time.Minute),
	})
	return token, err
}

func BindQQBotIdentity(token, appID string, identity AuthSessionIdentity) error {
	_, err := ConsumeAuthFlowWithAction(token, AuthFlowMatch{
		Purpose: qqBotBindingPurpose, Provider: qqBotIdentitySubject(appID, ""), Intent: AuthFlowIntentBind,
	}, func(tx *gorm.DB, flow *AuthFlow) error {
		if err := ValidateAuthSessionWithTx(tx, identity); err != nil {
			return err
		}
		return ClaimExternalIdentityWithTx(tx, QQBotIdentityProvider, flow.Payload, identity.UserID)
	})
	return err
}

func UnbindQQBotIdentity(identity AuthSessionIdentity) error {
	return DB.Transaction(func(tx *gorm.DB) error {
		now := time.Now()
		if err := tx.Model(&AuthFlow{}).Where("user_id = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ?",
			identity.UserID, qqBotGroupBindPurpose, now).Update("consumed_at", now).Error; err != nil {
			return err
		}
		if err := ValidateAuthSessionWithTx(tx, identity); err != nil {
			return err
		}
		return tx.Where("user_id = ? AND (provider = ? OR provider LIKE ?)",
			identity.UserID, QQBotIdentityProvider, qqBotGroupProvider+"%").Delete(&ExternalIdentityClaim{}).Error
	})
}

func HasQQBotIdentity(userID int) (bool, error) {
	var count int64
	err := DB.Model(&ExternalIdentityClaim{}).Where("user_id = ? AND (provider = ? OR provider LIKE ?)",
		userID, QQBotIdentityProvider, qqBotGroupProvider+"%").Count(&count).Error
	return count != 0, err
}

func GetQQBotUser(appID, openID string) (*User, error) {
	return getQQBotUser(QQBotIdentityProvider, qqBotIdentitySubject(appID, openID))
}

func GetQQBotGroupUser(appID, groupID, memberID string) (*User, error) {
	return getQQBotUser(qqBotGroupIdentityProvider(appID, groupID), qqBotIdentitySubject(appID, groupID+"\x00"+memberID))
}

func getQQBotUser(provider, subject string) (*User, error) {
	var claim ExternalIdentityClaim
	if err := DB.Select("user_id").Where("provider = ? AND subject = ?", provider, subject).Take(&claim).Error; err != nil {
		return nil, err
	}
	return GetSelfUserById(claim.UserId)
}

// ClaimQQBotAccountAction permits a signed QQ message to change account state
// once, including when Redis is disabled or the bot restarts.
func ClaimQQBotAccountAction(appID, openID, messageID string) error {
	now := time.Now()
	return DB.Create(&AuthFlow{
		TokenHash: authFlowTokenHash("qq_bot_action:" + qqBotIdentitySubject(appID, openID) + ":" + messageID),
		Purpose:   "qq_bot_action", ExpiresAt: now.Add(24 * time.Hour), ConsumedAt: &now,
	}).Error
}
