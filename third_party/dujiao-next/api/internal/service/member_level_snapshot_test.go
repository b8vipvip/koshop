package service

import (
	"errors"
	"testing"

	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/repository"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type memberLevelSnapshotRepo struct {
	repository.UserRepository
	afterRead func()
}

func (r *memberLevelSnapshotRepo) GetByID(id uint) (*models.User, error) {
	row, err := r.UserRepository.GetByID(id)
	if err == nil && row != nil && r.afterRead != nil {
		fn := r.afterRead
		r.afterRead = nil
		fn()
	}
	return row, err
}

func TestAssignDefaultLevelPreservesConcurrentUpgradeAndAccountData(t *testing.T) {
	svc, db := newMemberLevelServiceForTest(t)
	_ = createMemberLevelFixture(t, db, "assign-default", 0, "0", true)
	upgraded := createMemberLevelFixture(t, db, "assign-upgrade", 1, "1", false)
	user := createUserFixture(t, db, "default-race@example.invalid", 0)
	svc.userRepo = &memberLevelSnapshotRepo{UserRepository: svc.userRepo, afterRead: func() {
		if err := db.Model(&models.User{}).Where("id = ?", user.ID).Updates(map[string]interface{}{
			"member_level_id": upgraded.ID, "token_version": 7, "total_spent": "10.25", "status": "disabled",
		}).Error; err != nil {
			t.Fatal(err)
		}
	}}
	if err := svc.AssignDefaultLevel(user.ID); err != nil {
		t.Fatal(err)
	}
	var current models.User
	if err := db.First(&current, user.ID).Error; err != nil {
		t.Fatal(err)
	}
	if current.MemberLevelID != upgraded.ID || current.TokenVersion != 7 || current.Status != "disabled" || !current.TotalSpent.Decimal.Equal(decimal.RequireFromString("10.25")) {
		t.Fatal("assign default restored a stale account snapshot")
	}
}

func TestManualLevelUpdatePreservesConcurrentFinancialAndSecurityFields(t *testing.T) {
	svc, db := newMemberLevelServiceForTest(t)
	old := createMemberLevelFixture(t, db, "manual-old", 0, "0", true)
	next := createMemberLevelFixture(t, db, "manual-next", 2, "1", false)
	user := createUserFixture(t, db, "manual-snapshot@example.invalid", old.ID)
	svc.userRepo = &memberLevelSnapshotRepo{UserRepository: svc.userRepo, afterRead: func() {
		if err := db.Model(&models.User{}).Where("id = ?", user.ID).Updates(map[string]interface{}{
			"token_version": 4, "total_recharged": "25.50", "status": "disabled",
		}).Error; err != nil {
			t.Fatal(err)
		}
	}}
	if err := svc.SetUserLevel(user.ID, next.ID); err != nil {
		t.Fatal(err)
	}
	var current models.User
	if err := db.First(&current, user.ID).Error; err != nil {
		t.Fatal(err)
	}
	if current.MemberLevelID != next.ID || current.TokenVersion != 4 || current.Status != "disabled" || !current.TotalRecharged.Decimal.Equal(decimal.RequireFromString("25.50")) {
		t.Fatal("manual level change restored unrelated stale data")
	}
}

func TestManualLevelUpdateRejectsConcurrentSelection(t *testing.T) {
	svc, db := newMemberLevelServiceForTest(t)
	old := createMemberLevelFixture(t, db, "conflict-old", 0, "0", true)
	next := createMemberLevelFixture(t, db, "conflict-next", 1, "1", false)
	newer := createMemberLevelFixture(t, db, "conflict-newer", 2, "2", false)
	user := createUserFixture(t, db, "manual-conflict@example.invalid", old.ID)
	svc.userRepo = &memberLevelSnapshotRepo{UserRepository: svc.userRepo, afterRead: func() {
		if err := db.Model(&models.User{}).Where("id = ?", user.ID).Update("member_level_id", newer.ID).Error; err != nil {
			t.Fatal(err)
		}
	}}
	if err := svc.SetUserLevel(user.ID, next.ID); !errors.Is(err, ErrMemberLevelConcurrentUpdate) {
		t.Fatal("expected concurrent selection conflict")
	}
	var current models.User
	if err := db.First(&current, user.ID).Error; err != nil || current.MemberLevelID != newer.ID {
		t.Fatal("stale selection overwrote newer level")
	}
}
