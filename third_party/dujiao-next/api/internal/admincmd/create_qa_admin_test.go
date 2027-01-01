package admincmd

import (
	"strings"
	"testing"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/glebarez/sqlite"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func TestValidateQAUsername(t *testing.T) {
	for _, username := range []string{"qa_seller_20270101", "qa_operator_1", "qa_123456"} {
		if err := validateQAUsername(username); err != nil {
			t.Errorf("validateQAUsername(%q): %v", username, err)
		}
	}
	for _, username := range []string{"admin", "koshop-admin", "qa_", " qa_user", "qa_user ", "qa_user@example.com", "qa_中文"} {
		if err := validateQAUsername(username); err == nil {
			t.Errorf("validateQAUsername(%q) unexpectedly succeeded", username)
		}
	}
}

func TestGenerateQAPassword(t *testing.T) {
	first, err := generateQAPassword()
	if err != nil {
		t.Fatal(err)
	}
	second, err := generateQAPassword()
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != qaPasswordLength {
		t.Fatalf("password length = %d, want %d", len(first), qaPasswordLength)
	}
	for name, alphabet := range map[string]string{
		"uppercase": qaUpper, "lowercase": qaLower, "digit": qaDigits, "symbol": qaSymbols,
	} {
		found := false
		for _, r := range first {
			if strings.ContainsRune(alphabet, r) {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("generated password lacks %s character", name)
		}
	}
	if first == second {
		t.Fatal("two generated passwords unexpectedly match")
	}
}

func TestCreateQAAdminCreatesNonSuperAccountAndAudit(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.Admin{}, &models.AdminLoginLog{}); err != nil {
		t.Fatal(err)
	}
	previous := models.DB
	models.DB = db
	t.Cleanup(func() { models.DB = previous })

	password, err := createQAAdmin("qa_seller_test")
	if err != nil {
		t.Fatal(err)
	}
	admin, err := repository.NewAdminRepository(db).GetByUsername("qa_seller_test")
	if err != nil {
		t.Fatal(err)
	}
	if admin == nil {
		t.Fatal("QA admin was not persisted")
	}
	if admin.IsSuper {
		t.Fatal("QA admin must never be a super administrator")
	}
	if err := bcrypt.CompareHashAndPassword([]byte(admin.PasswordHash), []byte(password)); err != nil {
		t.Fatalf("generated password does not match stored hash: %v", err)
	}
	var audit models.AdminLoginLog
	if err := db.Where("admin_id = ?", admin.ID).First(&audit).Error; err != nil {
		t.Fatalf("audit record missing: %v", err)
	}
	if audit.EventType != constants.AdminLoginEventQAAdminCreatedByCLI || audit.Status != constants.AdminLoginStatusSuccess {
		t.Fatalf("unexpected audit event: %+v", audit)
	}
	if strings.Contains(audit.UserAgent, password) || strings.Contains(audit.RequestID, password) {
		t.Fatal("one-time password leaked into audit record")
	}
	if _, err := createQAAdmin("qa_seller_test"); err == nil {
		t.Fatal("duplicate QA username should be rejected")
	}
}
