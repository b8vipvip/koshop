package service

import (
	"errors"
	"testing"

	"github.com/dujiao-next/internal/models"
	"github.com/shopspring/decimal"
)

func TestCreateDefaultLevelFailurePreservesExistingDefault(t *testing.T) {
	svc, db := newMemberLevelServiceForTest(t)
	old := createMemberLevelFixture(t, db, "default-create-old", 0, "0", true)
	if err := db.Exec("CREATE TRIGGER reject_new_default BEFORE INSERT ON member_levels WHEN NEW.slug = 'default-create-fail' BEGIN SELECT RAISE(ABORT, 'synthetic insert failure'); END").Error; err != nil { t.Fatal(err) }
	newLevel := &models.MemberLevel{NameJSON: models.JSON{"zh-CN": "synthetic"}, Slug: "default-create-fail", SortOrder: 10, IsDefault: true, IsActive: true, DiscountRate: models.NewMoneyFromDecimal(decimal.NewFromInt(100))}
	if err := svc.CreateLevel(newLevel); err == nil { t.Fatal("expected insert failure") }
	current, err := svc.levelRepo.GetDefault()
	if err != nil || current == nil || current.ID != old.ID { t.Fatal("failed creation removed existing default") }
}

func TestUpdateDefaultLevelFailurePreservesExistingDefault(t *testing.T) {
	svc, db := newMemberLevelServiceForTest(t)
	old := createMemberLevelFixture(t, db, "default-update-old", 0, "0", true)
	newLevel := createMemberLevelFixture(t, db, "default-update-fail", 10, "1", false)
	if err := db.Exec("CREATE TRIGGER reject_update_default BEFORE UPDATE ON member_levels WHEN NEW.slug = 'default-update-fail' AND NEW.is_default = 1 BEGIN SELECT RAISE(ABORT, 'synthetic update failure'); END").Error; err != nil { t.Fatal(err) }
	newLevel.IsDefault = true
	if err := svc.UpdateLevel(&newLevel); err == nil { t.Fatal("expected update failure") }
	current, err := svc.levelRepo.GetDefault()
	if err != nil || current == nil || current.ID != old.ID { t.Fatal("failed update removed existing default") }
}

func TestDeletedLevelCannotBeResurrectedByStaleUpdate(t *testing.T) {
	svc, db := newMemberLevelServiceForTest(t)
	old := createMemberLevelFixture(t, db, "default-delete-old", 0, "0", true)
	stale := createMemberLevelFixture(t, db, "default-deleted-target", 10, "1", false)
	if err := svc.DeleteLevel(stale.ID); err != nil { t.Fatal(err) }
	stale.IsDefault = true
	if err := svc.UpdateLevel(&stale); !errors.Is(err, ErrMemberLevelNotFound) { t.Fatal("expected stale level not found") }
	target, err := svc.GetByID(stale.ID)
	if err != nil || target != nil { t.Fatal("deleted level was recreated") }
	current, err := svc.levelRepo.GetDefault()
	if err != nil || current == nil || current.ID != old.ID { t.Fatal("stale update removed existing default") }
}
