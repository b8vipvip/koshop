package service

import (
    "errors"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "gorm.io/gorm"
    "gorm.io/gorm/clause"
)

// ChannelCredentialContextKey carries only a server-side proof of the exact
// credential already authenticated by the channel signature middleware.
const ChannelCredentialContextKey = "verified_channel_credential"

var ErrChannelMutationAuthority = errors.New("channel mutation authority changed")

type ChannelCredentialProof struct {
    snapshot models.ChannelClient
}

func NewChannelCredentialProof(client *models.ChannelClient) *ChannelCredentialProof {
    if client == nil || client.ID == 0 || client.Status != 1 || client.ChannelKey == "" || client.ChannelSecret == "" {
        return nil
    }
    return &ChannelCredentialProof{snapshot: models.ChannelClient{
        ID: client.ID, ChannelKey: client.ChannelKey, ChannelSecret: client.ChannelSecret,
        ChannelType: client.ChannelType, Status: client.Status,
    }}
}

type ChannelMutationScope struct {
    credential *ChannelCredentialProof
    user models.User
    identity models.UserOAuthIdentity
}

func NewChannelMutationScope(credential *ChannelCredentialProof, user *models.User, identity *models.UserOAuthIdentity) *ChannelMutationScope {
    if credential == nil || user == nil || identity == nil || user.ID == 0 || identity.ID == 0 ||
        identity.UserID != user.ID || identity.Provider != constants.UserOAuthProviderTelegram || identity.ProviderUserID == "" {
        return nil
    }
    return &ChannelMutationScope{credential: credential, user: *user, identity: *identity}
}

// Validate the verified credential again without exposing its ciphertext or
// obtaining a fresh credential on behalf of an already-authenticated request.
func (s *ChannelClientService) ValidateChannelCredential(proof *ChannelCredentialProof) error {
    if s == nil || s.repo == nil || proof == nil { return ErrChannelMutationAuthority }
    before := proof.snapshot
    current, err := s.repo.FindByID(before.ID)
    if err != nil { return err }
    if current == nil || current.Status != 1 || current.ChannelKey != before.ChannelKey ||
        current.ChannelSecret != before.ChannelSecret || current.ChannelType != before.ChannelType {
        return ErrChannelMutationAuthority
    }
    return nil
}

// guardChannelMutationTx runs before the business write and holds locks until
// that write commits or rolls back. Lock identity before user, matching the
// identity transfer path. A stale owner or a rotated/disabled credential
// cannot redeem or consume a card under the previous authorization.
func guardChannelMutationTx(tx *gorm.DB, scope *ChannelMutationScope, userID uint) error {
    if tx == nil || scope == nil || scope.credential == nil || userID == 0 ||
        scope.user.ID != userID || scope.identity.UserID != userID {
        return ErrChannelMutationAuthority
    }
    lock := clause.Locking{Strength: "UPDATE"}
    var identity models.UserOAuthIdentity
    err := tx.Clauses(lock).Select("id").Where("id = ? AND user_id = ? AND provider = ? AND provider_user_id = ?",
        scope.identity.ID, userID, constants.UserOAuthProviderTelegram, scope.identity.ProviderUserID).Take(&identity).Error
    if errors.Is(err, gorm.ErrRecordNotFound) { return ErrChannelMutationAuthority }
    if err != nil { return err }
    var user models.User
    err = tx.Clauses(lock).Select("id").Where("id = ? AND token_version = ? AND LOWER(TRIM(status)) = ?",
        userID, scope.user.TokenVersion, constants.UserStatusActive).Take(&user).Error
    if errors.Is(err, gorm.ErrRecordNotFound) { return ErrChannelMutationAuthority }
    if err != nil { return err }
    // The conditional narrow update obtains the credential write lock and
    // never restores an older credential or regresses its last-used value.
    current, err := repository.NewChannelClientRepository(tx).RecordUseIfCurrent(&scope.credential.snapshot, time.Now())
    if err != nil { return err }
    if !current { return ErrChannelMutationAuthority }
    return nil
}
