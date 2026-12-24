package service

import (
	"context"
	"crypto/sha256"
	"github.com/redis/go-redis/v9"
	"fmt"
	"time"

	"github.com/dujiao-next/internal/crypto"
)

type totpEnableInput struct {
	tokenVersion uint64
	accountID         uint
	encKey            []byte
	pendingSecret     string
	pendingExpiresAt  *time.Time
	code              string
	recoveryCodeCount int
	now               func() time.Time
	checkFailures     func(uint) error
	verifyCode        func(secret, code string) bool
	bumpFailure       func(uint)
}

type totpEnableResult struct {
	tokenVersion uint64
	pendingSecret string
	pendingExpiry time.Time
	checkedAt time.Time
	encryptedSecret   string
	recoveryCodes     []string
	recoveryCodesJSON string
	enabledAt         time.Time
}

type totpEnableSubject struct {
	tokenVersion uint64
	exists           bool
	enabledAt        *time.Time
	pendingSecret    string
	pendingExpiresAt *time.Time
}

type totpEnableStore interface {
	loadTOTPEnableSubject(accountID uint) (totpEnableSubject, error)
	updateTOTPEnabledFromPrepared(accountID uint, result *totpEnableResult) error
	clearTOTPEnableFailures(accountID uint, subject totpEnableSubject)
	checkEnableFailures(accountID uint, subject totpEnableSubject) error
	verifyCode(secret, code string) bool
}

func enableTOTPFor(store totpEnableStore, input totpEnableInput) (*totpEnableResult, error) {
	subject, err := store.loadTOTPEnableSubject(input.accountID)
	if err != nil {
		return nil, err
	}
	if !subject.exists {
		return nil, ErrNotFound
	}
	if subject.tokenVersion != input.tokenVersion {
		return nil, ErrInvalidCredentials
	}
	if subject.enabledAt != nil {
		return nil, ErrTOTPAlreadyEnabled
	}

	input.pendingSecret = subject.pendingSecret
	input.pendingExpiresAt = subject.pendingExpiresAt
	input.checkFailures = func(id uint)error{return store.checkEnableFailures(id,subject)}
	input.verifyCode = store.verifyCode
	input.bumpFailure = nil // atomic attempt reservation already charged the request

	result, err := prepareTOTPEnable(input)
	if err != nil {
		return nil, err
	}
	result.tokenVersion = subject.tokenVersion
	result.pendingSecret = subject.pendingSecret
	result.pendingExpiry = *subject.pendingExpiresAt
	result.checkedAt = input.now()
	if err := store.updateTOTPEnabledFromPrepared(input.accountID, result); err != nil {
		return nil, err
	}
	store.clearTOTPEnableFailures(input.accountID,subject)
	return result, nil
}

func prepareTOTPEnable(input totpEnableInput) (*totpEnableResult, error) {
	if input.pendingSecret == "" || input.pendingExpiresAt == nil || input.now().After(*input.pendingExpiresAt) {
		return nil, ErrTOTPPendingExpired
	}
	if input.checkFailures != nil {
		if err := input.checkFailures(input.accountID); err != nil {
			return nil, err
		}
	}
	secret, err := crypto.Decrypt(input.encKey, input.pendingSecret)
	if err != nil {
		return nil, fmt.Errorf("decrypt pending: %w", err)
	}
	if input.verifyCode == nil || !input.verifyCode(secret, input.code) {
		if input.bumpFailure != nil {
			input.bumpFailure(input.accountID)
		}
		return nil, ErrTOTPCodeInvalid
	}
	encryptedSecret, err := crypto.Encrypt(input.encKey, secret)
	if err != nil {
		return nil, fmt.Errorf("re-encrypt secret: %w", err)
	}
	recoveryCodes, recoveryCodesJSON, err := generateRecoveryCodesPair(input.recoveryCodeCount)
	if err != nil {
		return nil, err
	}
	return &totpEnableResult{
		encryptedSecret:   encryptedSecret,
		recoveryCodes:     recoveryCodes,
		recoveryCodesJSON: recoveryCodesJSON,
		enabledAt:         input.now(),
	}, nil
}

// Scope the budget to one pending encrypted generation, not the whole account.
// Only a digest of the ciphertext is used in the Redis key.
func enrollmentAttemptKey(kind string,id uint,subject totpEnableSubject)string{
    digest:=sha256.Sum256([]byte(subject.pendingSecret))
    return fmt.Sprintf("2fa:enroll:v2:%s:%d:%d:%x",kind,id,subject.tokenVersion,digest)
}

var reserveEnrollmentAttemptScript=redis.NewScript(`
local count=redis.call('INCR',KEYS[1])
if count==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]) end
return count
`)

// Count before verification, atomically across instances. An unavailable
// configured Redis store fails closed; deployments intentionally lacking
// Redis retain their previous behavior.
func reserveEnrollmentAttempt(client *redis.Client,key string,max int,ttl time.Duration)(bool,error){
    if client==nil{return true,nil}
    count,err:=reserveEnrollmentAttemptScript.Run(context.Background(),client,[]string{key},ttl.Milliseconds()).Int()
    if err!=nil{return false,err}
    return count<=max,nil
}
