package service

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
)

type simultaneousVerifyCodeReads struct {
	repository.EmailVerifyCodeRepository
	arrived *sync.WaitGroup
	release <-chan struct{}
}

func (r *simultaneousVerifyCodeReads) GetLatest(email, purpose string) (*models.EmailVerifyCode, error) {
	record, err := r.EmailVerifyCodeRepository.GetLatest(email, purpose)
	r.arrived.Done()
	<-r.release
	return record, err
}

func TestVerifyCodeConcurrentSnapshotCannotSucceedTwice(t *testing.T) {
	svc, db := newRegistrationDomainPolicyAuthService(t)
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })

	now := time.Now()
	record := &models.EmailVerifyCode{
		Email: "fixture@example.invalid", Purpose: constants.VerifyPurposeReset,
		Code: "synthetic", SentAt: now, CreatedAt: now, ExpiresAt: now.Add(time.Minute),
	}
	if err := svc.codeRepo.Create(record); err != nil {
		t.Fatal(err)
	}
	const attempts = 16
	var arrived sync.WaitGroup
	arrived.Add(attempts)
	release := make(chan struct{})
	svc.codeRepo = &simultaneousVerifyCodeReads{EmailVerifyCodeRepository: svc.codeRepo, arrived: &arrived, release: release}
	results := make(chan error, attempts)
	for i := 0; i < attempts; i++ {
		go func() {
			_, err := svc.verifyCode(record.Email, record.Purpose, "synthetic")
			results <- err
		}()
	}
	// Every caller has already observed the same unclaimed database row.
	arrived.Wait()
	close(release)
	successes := 0
	for i := 0; i < attempts; i++ {
		err := <-results
		if err == nil {
			successes++
		} else if !errors.Is(err, ErrVerifyCodeInvalid) {
			t.Fatalf("unexpected losing claim error: %v", err)
		}
	}
	if successes != 1 {
		t.Fatalf("expected exactly one successful verification, got %d", successes)
	}
}
