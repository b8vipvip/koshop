package repository

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/dujiao-next/internal/models"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupVerifyClaimTest(t *testing.T) (*GormEmailVerifyCodeRepository, *gorm.DB) {
	t.Helper()
	dsn := fmt.Sprintf("file:email_verify_claim_%d?mode=memory&cache=shared", time.Now().UnixNano())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	// SQLite serializes writes anyway; keep this synthetic concurrent caller
	// test deterministic instead of depending on transient database locks.
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&models.EmailVerifyCode{}); err != nil {
		t.Fatal(err)
	}
	return NewEmailVerifyCodeRepository(db), db
}

func createVerifyClaimFixture(t *testing.T, repo *GormEmailVerifyCodeRepository, sent, expires time.Time, attempts int) *models.EmailVerifyCode {
	t.Helper()
	record := &models.EmailVerifyCode{
		Email: "fixture@example.invalid", Purpose: "reset", Code: "synthetic",
		SentAt: sent, CreatedAt: sent, ExpiresAt: expires, AttemptCount: attempts,
	}
	if err := repo.Create(record); err != nil {
		t.Fatal(err)
	}
	return record
}

func TestEmailCodeClaimSingleWinner(t *testing.T) {
	repo, _ := setupVerifyClaimTest(t)
	now := time.Now().UTC()
	record := createVerifyClaimFixture(t, repo, now.Add(-time.Minute), now.Add(time.Minute), 0)
	type result struct {
		ok  bool
		err error
	}
	const contenders = 32
	start := make(chan struct{})
	results := make(chan result, contenders)
	var wg sync.WaitGroup
	for i := 0; i < contenders; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			ok, err := repo.MarkVerified(record.ID, record.Email, record.Purpose, now, 5)
			results <- result{ok, err}
		}()
	}
	close(start)
	wg.Wait()
	close(results)
	winners := 0
	for r := range results {
		if r.err != nil {
			t.Fatal(r.err)
		}
		if r.ok {
			winners++
		}
	}
	if winners != 1 {
		t.Fatalf("expected one verification claim, got %d", winners)
	}
}

func TestEmailCodeClaimLatestExpiryAndAttemptBudget(t *testing.T) {
	repo, db := setupVerifyClaimTest(t)
	now := time.Now().UTC()
	old := createVerifyClaimFixture(t, repo, now.Add(-2*time.Minute), now.Add(time.Minute), 0)
	latest := createVerifyClaimFixture(t, repo, now.Add(-time.Minute), now.Add(time.Minute), 0)
	if ok, err := repo.MarkVerified(old.ID, old.Email, old.Purpose, now, 2); err != nil || ok {
		t.Fatalf("obsolete code must not be claimed: ok=%v err=%v", ok, err)
	}
	if ok, err := repo.IncrementAttempt(old.ID, old.Email, old.Purpose, now, 2); err != nil || ok {
		t.Fatalf("obsolete code must not charge attempts: ok=%v err=%v", ok, err)
	}
	for i := 0; i < 5; i++ {
		ok, err := repo.IncrementAttempt(latest.ID, latest.Email, latest.Purpose, now, 2)
		if err != nil || ok != (i < 2) {
			t.Fatalf("attempt %d: ok=%v err=%v", i, ok, err)
		}
	}
	if ok, err := repo.MarkVerified(latest.ID, latest.Email, latest.Purpose, now, 2); err != nil || ok {
		t.Fatalf("exhausted code must not be claimed: ok=%v err=%v", ok, err)
	}
	var saved models.EmailVerifyCode
	if err := db.First(&saved, latest.ID).Error; err != nil || saved.AttemptCount != 2 {
		t.Fatalf("attempt count must stop at configured budget: count=%d err=%v", saved.AttemptCount, err)
	}
	expired := createVerifyClaimFixture(t, repo, now, now.Add(-time.Second), 0)
	if ok, err := repo.MarkVerified(expired.ID, expired.Email, expired.Purpose, now, 2); err != nil || ok {
		t.Fatalf("expired code must not be claimed: ok=%v err=%v", ok, err)
	}
	if ok, err := repo.IncrementAttempt(expired.ID, expired.Email, expired.Purpose, now, 2); err != nil || ok {
		t.Fatalf("expired code must not be charged: ok=%v err=%v", ok, err)
	}
}
