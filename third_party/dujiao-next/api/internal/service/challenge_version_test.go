package service

import (
	"errors"
	"testing"
	"time"

	"github.com/dujiao-next/internal/config"
	"github.com/dujiao-next/internal/models"
	"github.com/golang-jwt/jwt/v5"
	"gorm.io/gorm"
)

func TestUserChallengeCannotUseRevokedCredentialVersion(t *testing.T) {
	auth, svc, repo, db := newUser2FATestServices(t)
	user := createActiveUser(t, repo, "challenge-revoke@example.invalid", "synthetic-password")
	codes, encoded, err := svc.generateRecoveryCodes(2)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateTOTPEnabled(user.ID, "synthetic-unused-secret", time.Now(), encoded); err != nil {
		t.Fatal(err)
	}
	login, err := auth.LoginStep1(user.Email, "synthetic-password", false)
	if err != nil || login == nil || !login.RequiresTOTP {
		t.Fatal("expected first-factor challenge")
	}
	claims, err := auth.ParseUserChallengeToken(login.ChallengeToken)
	if err != nil || claims.TokenVersion == nil {
		t.Fatal("expected version-bound challenge")
	}
	if err := db.Model(&models.User{}).Where("id = ?", user.ID).UpdateColumn("token_version", gorm.Expr("token_version + 1")).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.VerifyChallengeRecoveryCode(user.ID, *claims.TokenVersion, codes[0]); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("revoked challenge reached recovery code consumption")
	}
	if result, err := auth.CompleteChallengeLogin(user.ID, *claims.TokenVersion, false); result != nil || !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("revoked challenge completed with a newer access-token version")
	}
	current, err := repo.GetByID(user.ID)
	if err != nil || current == nil || current.RecoveryCodes != encoded || current.LastLoginAt != nil {
		t.Fatal("revoked challenge mutated a newer account")
	}
}

func TestAdminChallengeCannotUseRevokedCredentialVersion(t *testing.T) {
	svc, repo, db := newTOTPTestService(t)
	auth := NewAuthService(&config.Config{JWT: config.JWTConfig{SecretKey: "synthetic-admin-challenge", ExpireHours: 1}}, repo)
	hash, err := auth.HashPassword("synthetic-password")
	if err != nil {
		t.Fatal(err)
	}
	admin := &models.Admin{Username: "challenge-revoke-admin", PasswordHash: hash}
	if err := repo.Create(admin); err != nil {
		t.Fatal(err)
	}
	codes, encoded, err := svc.generateRecoveryCodes(2)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateTOTPEnabled(admin.ID, "synthetic-unused-secret", time.Now(), encoded); err != nil {
		t.Fatal(err)
	}
	login, err := auth.Login(admin.Username, "synthetic-password")
	if err != nil || login == nil || !login.RequiresTOTP {
		t.Fatal("expected first-factor challenge")
	}
	claims, err := auth.ParseChallengeToken(login.ChallengeToken)
	if err != nil || claims.TokenVersion == nil {
		t.Fatal("expected version-bound admin challenge")
	}
	if err := db.Model(&models.Admin{}).Where("id = ?", admin.ID).UpdateColumn("token_version", gorm.Expr("token_version + 1")).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.VerifyChallengeRecoveryCode(admin.ID, *claims.TokenVersion, codes[0]); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("revoked admin challenge reached recovery code consumption")
	}
	if result, err := auth.CompleteLoginAfter2FA(admin.ID, *claims.TokenVersion); result != nil || !errors.Is(err, ErrInvalidCredentials) {
		t.Fatal("revoked admin challenge completed with a newer token version")
	}
	current, err := repo.GetByID(admin.ID)
	if err != nil || current == nil || current.RecoveryCodes != encoded || current.LastLoginAt != nil {
		t.Fatal("revoked challenge mutated a newer admin")
	}
}

func TestLegacyChallengeWithoutVersionMustRestart(t *testing.T) {
	userAuth, _, _, _ := newUser2FATestServices(t)
	adminAuth := NewAuthService(&config.Config{JWT: config.JWTConfig{SecretKey: "synthetic-admin-challenge", ExpireHours: 1}}, nil)
	now := time.Now()
	registered := jwt.RegisteredClaims{ID: "synthetic-jti", IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute))}
	u := UserChallengeClaims{UserID: 1, JTI: registered.ID, Purpose: UserChallengePurpose2FA, Typ: TokenTyp2FAChallenge, RegisteredClaims: registered}
	a := ChallengeClaims{AdminID: 1, JTI: registered.ID, Purpose: ChallengePurpose2FA, Typ: TokenTyp2FAChallenge, RegisteredClaims: registered}
	ut, err := jwt.NewWithClaims(jwt.SigningMethodHS256, u).SignedString([]byte(userAuth.cfg.UserJWT.SecretKey))
	if err != nil {
		t.Fatal(err)
	}
	at, err := jwt.NewWithClaims(jwt.SigningMethodHS256, a).SignedString([]byte(adminAuth.cfg.JWT.SecretKey))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := userAuth.ParseUserChallengeToken(ut); err == nil {
		t.Fatal("versionless user challenge must restart")
	}
	if _, err := adminAuth.ParseChallengeToken(at); err == nil {
		t.Fatal("versionless admin challenge must restart")
	}
}
