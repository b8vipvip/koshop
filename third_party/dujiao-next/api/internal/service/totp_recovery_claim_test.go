package service

import (
	"errors"
	"sync"
	"testing"
	"time"
)

// The caller provides an already-read snapshot, so both goroutines
// deterministically compete against the exact same database generation.
func concurrentRecoveryClaims(t *testing.T, left, right func() error, want int) {
	t.Helper()
	start := make(chan struct{})
	results := make(chan error, 2)
	var wg sync.WaitGroup
	for _, consume := range []func() error{left, right} {
		wg.Add(1)
		go func(fn func() error) {
			defer wg.Done()
			<-start
			results <- fn()
		}(consume)
	}
	close(start)
	wg.Wait()
	close(results)
	success := 0
	for err := range results {
		if err == nil {
			success++
		} else if !errors.Is(err, ErrTOTPRecoveryInvalid) {
			t.Fatalf("unexpected recovery claim failure: %v", err)
		}
	}
	if success != want {
		t.Fatalf("successful recovery claims=%d; want %d", success, want)
	}
}

func TestAdminRecoveryCodeClaimAndDistinctConcurrentCodes(t *testing.T) {
	svc, repo, db := newTOTPTestService(t)
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	admin := createTOTPTestAdmin(t, repo, "synthetic-claim-admin")
	codes, jsonCodes, err := svc.generateRecoveryCodes(3)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateTOTPEnabled(admin.ID, "synthetic", time.Now(), jsonCodes); err != nil {
		t.Fatal(err)
	}
	snapshot, err := repo.GetByID(admin.ID)
	if err != nil {
		t.Fatal(err)
	}
	concurrentRecoveryClaims(t, func() error { return svc.consumeRecoveryCode(snapshot, codes[0]) },
		func() error { return svc.consumeRecoveryCode(snapshot, codes[0]) }, 1)
	snapshot, err = repo.GetByID(admin.ID)
	if err != nil {
		t.Fatal(err)
	}
	concurrentRecoveryClaims(t, func() error { return svc.consumeRecoveryCode(snapshot, codes[1]) },
		func() error { return svc.consumeRecoveryCode(snapshot, codes[2]) }, 2)
	latest, err := repo.GetByID(admin.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, code := range codes {
		if _, err := matchAndConsumeRecoveryCode(latest.RecoveryCodes, code, time.Now()); !errors.Is(err, ErrTOTPRecoveryInvalid) {
			t.Fatal("a consumed recovery code was resurrected")
		}
	}
	if err := repo.ClearTOTP(admin.ID); err != nil {
		t.Fatal(err)
	}
	if ok, err := repo.ReplaceRecoveryCodesIfCurrent(latest.ID, latest.RecoveryCodes, *latest.TOTPEnabledAt, latest.TokenVersion, jsonCodes); err != nil || ok {
		t.Fatalf("obsolete regeneration must not restore reset codes: ok=%v err=%v", ok, err)
	}
}

func TestUserRecoveryCodeClaimAndDistinctConcurrentCodes(t *testing.T) {
	svc, repo, db := newUserTOTPTestService(t)
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	user := createUserTOTPTestUser(t, repo, "synthetic-claim@example.invalid")
	codes, jsonCodes, err := svc.generateRecoveryCodes(3)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateTOTPEnabled(user.ID, "synthetic", time.Now(), jsonCodes); err != nil {
		t.Fatal(err)
	}
	snapshot, err := repo.GetByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	concurrentRecoveryClaims(t, func() error { return svc.consumeRecoveryCode(snapshot, codes[0]) },
		func() error { return svc.consumeRecoveryCode(snapshot, codes[0]) }, 1)
	snapshot, err = repo.GetByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	concurrentRecoveryClaims(t, func() error { return svc.consumeRecoveryCode(snapshot, codes[1]) },
		func() error { return svc.consumeRecoveryCode(snapshot, codes[2]) }, 2)
	latest, err := repo.GetByID(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, code := range codes {
		if _, err := matchAndConsumeRecoveryCode(latest.RecoveryCodes, code, time.Now()); !errors.Is(err, ErrTOTPRecoveryInvalid) {
			t.Fatal("a consumed recovery code was resurrected")
		}
	}
	if err := repo.ClearTOTP(user.ID); err != nil {
		t.Fatal(err)
	}
	if ok, err := repo.ReplaceRecoveryCodesIfCurrent(latest.ID, latest.RecoveryCodes, *latest.TOTPEnabledAt, latest.TokenVersion, jsonCodes); err != nil || ok {
		t.Fatalf("obsolete regeneration must not restore reset codes: ok=%v err=%v", ok, err)
	}
}
