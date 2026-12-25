package repository

import (
	"fmt"
	"testing"
	"time"

	"github.com/dujiao-next/internal/models"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

// Seller BFF chat mappings must preserve the actual authenticated identity.
// Dujiao uses exact database equality, not a case-folded account namespace.
func TestAdminUsernameCaseDistinctAuthority(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:admin_case_%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&models.Admin{}); err != nil {
		t.Fatal(err)
	}
	a := models.Admin{Username: "CaseSeller", PasswordHash: "synthetic-first"}
	b := models.Admin{Username: "caseseller", PasswordHash: "synthetic-second"}
	if err := db.Create(&a).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&b).Error; err != nil {
		t.Fatal(err)
	}
	repo := NewAdminRepository(db)
	first, err := repo.GetByUsername(a.Username)
	if err != nil || first == nil || first.ID != a.ID {
		t.Fatal("first canonical username authority mismatch")
	}
	second, err := repo.GetByUsername(b.Username)
	if err != nil || second == nil || second.ID != b.ID || first.ID == second.ID {
		t.Fatal("case-distinct account authority collapsed")
	}
	if other, err := repo.GetByUsername("CASESELLER"); err != nil || other != nil {
		t.Fatal("unregistered case variant inherited authority")
	}
}
