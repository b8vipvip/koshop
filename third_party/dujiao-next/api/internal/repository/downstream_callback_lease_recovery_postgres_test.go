package repository

import (
	"strings"
	"testing"
	"time"

	"github.com/dujiao-next/internal/constants"
	"github.com/dujiao-next/internal/models"
	"github.com/dujiao-next/internal/testsupport"
)

func TestCIPostgresCallbackLeaseReclaimFencesStaleWorker(t *testing.T) {
	db := testsupport.OpenIsolatedPostgres(t, &models.DownstreamOrderRef{})
	repo := NewDownstreamOrderRefRepository(db)
	row := &models.DownstreamOrderRef{
		OrderID: 901, ApiCredentialID: 1,
		CallbackURL: "https://example.invalid/reclaim",
		CallbackStatus: constants.CallbackStatusPending,
	}
	if err := repo.Create(row); err != nil { t.Fatal(err) }

	now := time.Now().UTC().Truncate(time.Microsecond)
	if _, err := repo.StageCallbackEvent(row.ID, strings.Repeat("c", 64), now); err != nil { t.Fatal(err) }
	oldUntil := now.Add(time.Minute)
	old, err := repo.ClaimCallback(row.ID, 1, "lease-old", now, oldUntil)
	if err != nil || old == nil || old.CallbackLeaseToken != "lease-old" { t.Fatalf("initial lease: %#v %v", old, err) }

	early, err := repo.ClaimCallback(row.ID, 1, "lease-early", oldUntil.Add(-time.Microsecond), oldUntil.Add(time.Minute))
	if err != nil || early != nil { t.Fatalf("active lease was reclaimed early: %#v %v", early, err) }

	reclaimed, err := repo.ClaimCallback(row.ID, 1, "lease-new", oldUntil, oldUntil.Add(time.Minute))
	if err != nil || reclaimed == nil || reclaimed.CallbackLeaseToken != "lease-new" { t.Fatalf("expired lease was not reclaimed: %#v %v", reclaimed, err) }

	stale, err := repo.FinishCallback(row.ID, 1, "lease-old", oldUntil.Add(time.Second), true, nil)
	if err != nil || stale.Applied || stale.Newer { t.Fatalf("stale worker changed reclaimed lease: %#v %v", stale, err) }
	current, err := repo.GetByID(row.ID)
	if err != nil || current == nil || current.CallbackStatus != constants.CallbackStatusPending ||
		current.CallbackLeaseToken != "lease-new" || current.CallbackLeaseRevision != 1 {
		t.Fatalf("new lease was not preserved: %#v %v", current, err)
	}

	finished, err := repo.FinishCallback(row.ID, 1, "lease-new", oldUntil.Add(2*time.Second), true, nil)
	if err != nil || !finished.Applied || finished.Newer { t.Fatalf("current worker could not finish: %#v %v", finished, err) }
	current, err = repo.GetByID(row.ID)
	if err != nil || current == nil || current.CallbackStatus != constants.CallbackStatusSent ||
		current.CallbackLeaseToken != "" || current.CallbackNextAt != nil {
		t.Fatalf("successful completion not persisted: %#v %v", current, err)
	}
}

func TestCIPostgresListDueCallbacksExcludesLegacyFutureAndActiveLease(t *testing.T) {
	db := testsupport.OpenIsolatedPostgres(t, &models.DownstreamOrderRef{})
	repo := NewDownstreamOrderRefRepository(db)
	now := time.Now().UTC().Truncate(time.Microsecond)
	create := func(orderID uint) *models.DownstreamOrderRef {
		t.Helper()
		row := &models.DownstreamOrderRef{
			OrderID: orderID, ApiCredentialID: 1,
			CallbackURL: "https://example.invalid/recovery",
			CallbackStatus: constants.CallbackStatusPending,
		}
		if err := repo.Create(row); err != nil { t.Fatal(err) }
		return row
	}

	legacy := create(902) // revision zero: never auto-replay pre-outbox history
	due := create(903)
	future := create(904)
	if _, err := repo.StageCallbackEvent(due.ID, strings.Repeat("d", 64), now); err != nil { t.Fatal(err) }
	if _, err := repo.StageCallbackEvent(future.ID, strings.Repeat("e", 64), now.Add(time.Minute)); err != nil { t.Fatal(err) }
	claimed, err := repo.ClaimCallback(due.ID, 1, "lease-recovery", now, now.Add(2*time.Minute))
	if err != nil || claimed == nil { t.Fatalf("claim due event: %#v %v", claimed, err) }

	rows, err := repo.ListDueCallbacks(now, 100)
	if err != nil { t.Fatal(err) }
	if len(rows) != 0 { t.Fatalf("recovery returned legacy, future, or leased rows: %#v", rows) }

	rows, err = repo.ListDueCallbacks(now.Add(2*time.Minute), 100)
	if err != nil { t.Fatal(err) }
	if len(rows) != 1 || rows[0].ID != due.ID {
		t.Fatalf("expired lease should be recoverable, legacy/future should not: %#v", rows)
	}
	if legacy.CallbackRevision != 0 { t.Fatal("legacy fixture unexpectedly staged") }
}
