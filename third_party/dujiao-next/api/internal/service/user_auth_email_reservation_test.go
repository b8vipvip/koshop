package service

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
)

type failedSendReservationRepo struct { repository.EmailVerifyCodeRepository }
func (r failedSendReservationRepo) ReserveSend(*models.EmailVerifyCode, time.Duration) (bool, error) {
	return false, errors.New("synthetic reservation failure")
}

func TestVerifyCodeReservationCommitsBeforeDeliveryAndRetainsUncertainReceipt(t *testing.T) {
	svc, _ := newRegistrationDomainPolicyAuthService(t)
	address := "reserved@example.invalid"
	purpose := constants.VerifyPurposeReset
	failure := errors.New("synthetic uncertain delivery")
	var sentCode string
	send := func(email, code, p, locale string) error {
		record, err := svc.codeRepo.GetLatest(email, p)
		if err != nil || record == nil || record.Code != code { t.Fatal("delivery preceded durable reservation") }
		sentCode = code
		return failure
	}
	if err := svc.sendVerifyCodeWithSender(address, purpose, constants.LocaleZhCN, send); !errors.Is(err, failure) {
		t.Fatal("expected delivery uncertainty to be returned")
	}
	if sentCode == "" { t.Fatal("sender did not receive generated synthetic code") }
	if _, err := svc.verifyCode(address, purpose, sentCode); err != nil { t.Fatal("uncertain delivery record was discarded") }
	if err := svc.sendVerifyCodeWithSender(address, purpose, constants.LocaleZhCN, func(string, string, string, string) error { t.Fatal("cooldown permitted duplicate delivery"); return nil }); !errors.Is(err, ErrVerifyCodeTooFrequent) {
		t.Fatal("uncertain delivery discarded cooldown")
	}
}

func TestVerifyCodeDoesNotDeliverWhenReservationFails(t *testing.T) {
	svc, _ := newRegistrationDomainPolicyAuthService(t)
	svc.codeRepo = failedSendReservationRepo{svc.codeRepo}
	if err := svc.sendVerifyCodeWithSender("reservation-failure@example.invalid", constants.VerifyPurposeReset, constants.LocaleZhCN, func(string, string, string, string) error { t.Fatal("delivery attempted without durable record"); return nil }); err == nil {
		t.Fatal("expected reservation failure")
	}
}

func TestVerifyCodeConcurrentSendReservesOneDelivery(t *testing.T) {
	svc, db := newRegistrationDomainPolicyAuthService(t)
	sqlDB, err := db.DB()
	if err != nil { t.Fatal(err) }
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func(){ _ = sqlDB.Close() })
	var deliveries atomic.Int64
	const callers = 16
	start := make(chan struct{})
	results := make(chan error, callers)
	var ready sync.WaitGroup
	ready.Add(callers)
	for i:=0; i<callers; i++ {
		go func(){
			ready.Done()
			<-start
			results <- svc.sendVerifyCodeWithSender("concurrent-reservation@example.invalid", constants.VerifyPurposeReset, constants.LocaleZhCN, func(string, string, string, string) error { deliveries.Add(1); return nil })
		}()
	}
	ready.Wait()
	close(start)
	successes := 0
	for i:=0; i<callers; i++ {
		err := <-results
		if err == nil { successes++ } else if !errors.Is(err, ErrVerifyCodeTooFrequent) { t.Fatalf("unexpected reservation error: %v", err) }
	}
	if successes != 1 || deliveries.Load() != 1 { t.Fatal("concurrent callers sent more than one code") }
}
