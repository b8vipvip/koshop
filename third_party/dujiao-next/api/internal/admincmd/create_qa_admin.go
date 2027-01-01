package admincmd

import (
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

const (
	qaPasswordLength = 40
	qaUpper          = "ABCDEFGHJKLMNPQRSTUVWXYZ"
	qaLower          = "abcdefghijkmnopqrstuvwxyz"
	qaDigits         = "23456789"
	qaSymbols        = "!@#$%^&*()-_=+"
)

func validateQAUsername(username string) error {
	if username != strings.TrimSpace(username) || len(username) < 6 || len(username) > 64 || !strings.HasPrefix(username, "qa_") {
		return errors.New("QA 用户名必须以 qa_ 开头，长度为 6–64 个字符")
	}
	for _, r := range username {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return errors.New("QA 用户名只能包含 ASCII 字母、数字、下划线和连字符")
		}
	}
	return nil
}

func randomCharacter(alphabet string) (byte, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
	if err != nil {
		return 0, err
	}
	return alphabet[n.Int64()], nil
}

func generateQAPassword() (string, error) {
	alphabet := qaUpper + qaLower + qaDigits + qaSymbols
	password := make([]byte, qaPasswordLength)
	classes := []string{qaUpper, qaLower, qaDigits, qaSymbols}
	for i, class := range classes {
		ch, err := randomCharacter(class)
		if err != nil {
			return "", err
		}
		password[i] = ch
	}
	for i := len(classes); i < len(password); i++ {
		ch, err := randomCharacter(alphabet)
		if err != nil {
			return "", err
		}
		password[i] = ch
	}
	for i := len(password) - 1; i > 0; i-- {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(i+1)))
		if err != nil {
			return "", err
		}
		j := int(n.Int64())
		password[i], password[j] = password[j], password[i]
	}
	return string(password), nil
}

// createQAAdmin creates a least-privilege, non-super administrator and returns
// its one-time generated password. The password is never written to audit logs.
func createQAAdmin(username string) (string, error) {
	if err := validateQAUsername(username); err != nil {
		return "", err
	}
	repo := repository.NewAdminRepository(models.DB)
	existing, err := repo.GetByUsername(username)
	if err != nil {
		return "", fmt.Errorf("查询 QA 用户失败: %w", err)
	}
	if existing != nil {
		return "", fmt.Errorf("QA 用户 %q 已存在", username)
	}
	password, err := generateQAPassword()
	if err != nil {
		return "", fmt.Errorf("生成一次性密码失败: %w", err)
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return "", fmt.Errorf("密码哈希失败: %w", err)
	}
	admin := &models.Admin{Username: username, PasswordHash: string(hash), IsSuper: false}
	if err := repo.Create(admin); err != nil {
		return "", fmt.Errorf("创建 QA 用户失败: %w", err)
	}
	logRepo := repository.NewAdminLoginLogRepository(models.DB)
	audit := &models.AdminLoginLog{
		AdminID: admin.ID, Username: admin.Username,
		EventType: constants.AdminLoginEventQAAdminCreatedByCLI,
		Status: constants.AdminLoginStatusSuccess,
		ClientIP: "cli", UserAgent: "admin-tool",
		RequestID: "cli-" + uuid.NewString(),
	}
	if err := logRepo.Create(audit); err != nil {
		if rollbackErr := repo.Delete(admin.ID); rollbackErr != nil {
			return "", fmt.Errorf("QA 用户已创建但审计写入失败，且回滚失败: audit=%v rollback=%w", err, rollbackErr)
		}
		return "", fmt.Errorf("审计写入失败，已回滚 QA 用户创建: %w", err)
	}
	_ = time.Now() // Keep creation timestamps managed by the repository/model layer.
	return password, nil
}
