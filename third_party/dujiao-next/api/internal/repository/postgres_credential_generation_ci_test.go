package repository

import (
    "errors"
    "fmt"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/testsupport"
)

func TestCIPostgresOAuthCreateSingleBinding(t *testing.T) {
    db := testsupport.OpenIsolatedPostgres(t, &models.User{}, &models.UserOAuthIdentity{})
    repo := NewUserOAuthIdentityRepository(db)
    user := &models.User{Email: "ci-create@example.invalid", PasswordHash: "synthetic", Status: constants.UserStatusActive}
    if err := db.Create(user).Error; err != nil { t.Fatal(err) }
    winners := raceCIPostgresAuthority(t, 8, func(i int) ciAuthorityResult {
        identity := &models.UserOAuthIdentity{UserID: user.ID, Provider: "telegram", ProviderUserID: fmt.Sprintf("ci-%d", i)}
        err := repo.CreateForCurrentUser(identity, user)
        return ciAuthorityResult{err == nil, err}
    }, ErrOAuthUserProviderConflict)
    var rows []models.UserOAuthIdentity
    if err := db.Where("user_id = ? AND provider = ?", user.ID, "telegram").Find(&rows).Error; err != nil || winners != 1 || len(rows) != 1 {
        t.Fatalf("OAuth create winners=%d durable rows=%d err=%v", winners, len(rows), err)
    }
    // Authenticated account snapshot must be retired once its token generation changes.
    if err := db.Model(&models.User{}).Where("id = ?", user.ID).UpdateColumn("token_version", user.TokenVersion+1).Error; err != nil { t.Fatal(err) }
    stale := &models.UserOAuthIdentity{UserID:user.ID, Provider:"synthetic-other", ProviderUserID:"ci-stale"}
    if err := repo.CreateForCurrentUser(stale,user); !errors.Is(err,errOAuthSnapshotChanged) { t.Fatalf("obsolete account snapshot was not rejected: %v",err) }
    var count int64
    if err := db.Model(&models.UserOAuthIdentity{}).Where("user_id = ?",user.ID).Count(&count).Error; err != nil || count != 1 { t.Fatalf("stale creation changed rows=%d err=%v",count,err) }
    t.Log("8 concurrent OAuth bindings to one account/provider: one durable binding; retired account generation cannot add another")
}

func TestCIPostgresChannelTelemetryAndRotation(t *testing.T) {
    db := testsupport.OpenIsolatedPostgres(t, &models.ChannelClient{})
    repo := NewChannelClientRepository(db)
    row := &models.ChannelClient{Name:"ci",ChannelType:"telegram",ChannelKey:"ci-synthetic-key",ChannelSecret:"ci-synthetic-ciphertext",Status:1}
    if err := repo.Create(row); err != nil { t.Fatal(err) }
    before, err := repo.FindByID(row.ID)
    if err != nil || before == nil { t.Fatal("missing synthetic channel") }
    now := time.Now().UTC().Truncate(time.Microsecond)
    updates := raceCIPostgresAuthority(t, 8, func(i int) ciAuthorityResult {
        ok, err := repo.RecordUseIfCurrent(before,now.Add(time.Duration(i)*time.Second))
        return ciAuthorityResult{ok,err}
    },nil)
    current,err := repo.FindByID(row.ID)
    if err != nil || current == nil || updates != 8 || current.LastUsedAt == nil || !current.LastUsedAt.Equal(now.Add(7*time.Second)) || !current.UpdatedAt.Equal(before.UpdatedAt) {
        t.Fatalf("telemetry not monotonic or modified edit generation: updates=%d err=%v",updates,err)
    }
    winners := raceCIPostgresAuthority(t,8,func(i int)ciAuthorityResult{
        secret := fmt.Sprintf("ci-rotated-%d",i)
        ok,err := repo.UpdateIfCurrent(current,ChannelClientPatch{ChannelSecret:&secret})
        return ciAuthorityResult{ok,err}
    },nil)
    latest,err := repo.FindByID(row.ID)
    if err != nil || latest == nil || winners != 1 || latest.ChannelSecret == before.ChannelSecret { t.Fatalf("rotation winners=%d err=%v",winners,err) }
    if ok,err := repo.RecordUseIfCurrent(before,now.Add(time.Hour)); err != nil || ok { t.Fatal("retired credential still accepted") }
    if ok,err := repo.DeleteIfCurrent(latest); err != nil || !ok { t.Fatal("current deletion failed") }
    if ok,err := repo.RecordUseIfCurrent(latest,now.Add(2*time.Hour)); err != nil || ok { t.Fatal("deleted credential still accepted") }
    if got,err := repo.FindByID(row.ID); err != nil || got != nil { t.Fatal("deleted credential resurrected") }
    t.Log("8 concurrent telemetry writes preserve max time; 8 concurrent rotations have one winner; retired/deleted credentials cannot record use")
}
