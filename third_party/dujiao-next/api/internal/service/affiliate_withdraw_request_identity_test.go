package service

import(
    "errors"
    "strings"
    "testing"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)
func TestAffiliateWithdrawRequestIdentityExactReplayAndRollback(t *testing.T){
    for _,failure:=range []bool{false,true}{
        name:="exact";if failure{name="reservation-rollback"}
        t.Run(name,func(t *testing.T){
            svc,db:=setupAffiliateServiceTest(t)
            if err:=db.AutoMigrate(&models.Order{},&models.AffiliateCommission{},&models.AffiliateWithdrawRequest{});err!=nil{t.Fatal(err)}
            user:=createAffiliateTestUser(t,db,"withdraw-id@example.invalid")
            profile:=createAffiliateTestProfile(t,db,user.ID,"fixture-withdraw-id",constants.AffiliateProfileStatusActive)
            order:=createTestOrder(t,db,user.ID,"fixture-withdraw-id-order",decimal.NewFromInt(100))
            repo:=repository.NewAffiliateRepository(db)
            row:=models.AffiliateCommission{AffiliateProfileID:profile.ID,OrderID:order.ID,CommissionType:constants.AffiliateCommissionTypeOrder,BaseAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),CommissionAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Status:constants.AffiliateCommissionStatusAvailable}
            if err:=repo.CreateCommission(&row);err!=nil{t.Fatal(err)}
            input:=AffiliateWithdrawApplyInput{RequestID:"7f16f8a3-0c35-4d05-a3fc-bb39418710b1",Amount:decimal.NewFromInt(7),Channel:"synthetic",Account:"fixture"}
            if failure{if err:=db.Exec("CREATE TRIGGER fail_withdraw_reserve BEFORE UPDATE OF withdraw_request_id ON affiliate_commissions BEGIN SELECT RAISE(ABORT,'synthetic reserve failure'); END").Error;err!=nil{t.Fatal(err)}}
            first,err:=svc.ApplyWithdraw(user.ID,input)
            if failure{
                if err==nil||first!=nil{t.Fatal("failed reservation returned success")}
                var count int64
                if err:=db.Model(&models.AffiliateWithdrawRequest{}).Count(&count).Error;err!=nil||count!=0{t.Fatal("failed reservation created request")}
                if err:=db.Model(&models.AffiliateCommission{}).Count(&count).Error;err!=nil||count!=1{t.Fatal("failed split not rolled back")}
                if err:=db.Exec("DROP TRIGGER fail_withdraw_reserve").Error;err!=nil{t.Fatal(err)}
                first,err=svc.ApplyWithdraw(user.ID,input)
            }
            if err!=nil||first==nil||first.RequestReplay||first.RequestID!=input.RequestID{t.Fatalf("initial receipt failed %v",err)}
            // Exact retry after amount/settings/profile changes returns the
            // existing record without reserving a second amount.
            again,err:=svc.ApplyWithdraw(user.ID,input)
            if err!=nil||again==nil||again.ID!=first.ID||!again.RequestReplay||again.RequestID!=input.RequestID{t.Fatalf("exact replay failed %v",err)}
            for _,field:=range []string{"amount","channel","account"}{
                changed:=input
                switch field{case "amount":changed.Amount=decimal.NewFromInt(8);case "channel":changed.Channel="changed";case "account":changed.Account="changed"}
                if _,err:=svc.ApplyWithdraw(user.ID,changed);!errors.Is(err,ErrAffiliateWithdrawRequestConflict){t.Errorf("%s conflict not fenced %v",field,err)}
            }
            invalid:=input;invalid.RequestID="not-uuid"
            if _,err:=svc.ApplyWithdraw(user.ID,invalid);!errors.Is(err,ErrAffiliateWithdrawRequestInvalid){t.Fatal("malformed ID accepted")}
            // Review/status and profile deactivation may occur after a lost
            // response. A confirmed immutable receipt is still readable.
            if err:=db.Model(&models.AffiliateWithdrawRequest{}).Where("id=?",first.ID).Update("status",constants.AffiliateWithdrawStatusPaid).Error;err!=nil{t.Fatal(err)}
            if err:=db.Model(&profile).Update("status",constants.AffiliateProfileStatusDisabled).Error;err!=nil{t.Fatal(err)}
            if _,err:=svc.settingService.UpdateAffiliateSetting(AffiliateSetting{Enabled:false,CommissionRate:20});err!=nil{t.Fatal(err)}
            again,err=svc.ApplyWithdraw(user.ID,input)
            if err!=nil||again==nil||again.ID!=first.ID||again.Status!=constants.AffiliateWithdrawStatusPaid{t.Fatalf("terminal replay failed %v",err)}
            var count int64;if err:=db.Model(&models.AffiliateWithdrawRequest{}).Count(&count).Error;err!=nil||count!=1{t.Fatal("duplicate withdrawal request")}
            var commissions []models.AffiliateCommission;if err:=db.Find(&commissions).Error;err!=nil{t.Fatal(err)}
            reserved:=decimal.Zero
            for _,r:=range commissions{if r.WithdrawRequestID!=nil&&*r.WithdrawRequestID==first.ID{reserved=reserved.Add(r.CommissionAmount.Decimal)}}
            if !reserved.Equal(input.Amount){t.Fatal("reservation duplicated")}
            if err:=db.Delete(first).Error;err!=nil{t.Fatal(err)}
            if _,err:=svc.ApplyWithdraw(user.ID,input);!errors.Is(err,ErrAffiliateWithdrawRequestConflict){t.Fatal("deleted key resurrected")}
        })
    }
}

func TestAffiliateWithdrawLegacyRequestKeyAndUniqueNullableIndex(t *testing.T){
    svc,db:=setupAffiliateServiceTest(t)
    if err:=db.AutoMigrate(&models.Order{},&models.AffiliateCommission{},&models.AffiliateWithdrawRequest{});err!=nil{t.Fatal(err)}
    user:=createAffiliateTestUser(t,db,"withdraw-legacy@example.invalid")
    profile:=createAffiliateTestProfile(t,db,user.ID,"fixture-legacy",constants.AffiliateProfileStatusActive)
    order:=createTestOrder(t,db,user.ID,"fixture-legacy-order",decimal.NewFromInt(100))
    repo:=repository.NewAffiliateRepository(db)
    row:=models.AffiliateCommission{AffiliateProfileID:profile.ID,OrderID:order.ID,CommissionType:constants.AffiliateCommissionTypeOrder,BaseAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100)),CommissionAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Status:constants.AffiliateCommissionStatusAvailable}
    if err:=repo.CreateCommission(&row);err!=nil{t.Fatal(err)}
    input:=AffiliateWithdrawApplyInput{Amount:decimal.NewFromInt(7),Channel:"synthetic",Account:"fixture"}
    a,err:=svc.ApplyWithdraw(user.ID,input);if err!=nil{t.Fatal(err)}
    b,err:=svc.ApplyWithdraw(user.ID,input);if err!=nil{t.Fatal(err)}
    if a.ID==b.ID||a.RequestKey!=nil||b.RequestKey!=nil{t.Fatal("legacy calls must remain distinct with nullable keys")}
    key:="fixture-unique"
    item:=models.AffiliateWithdrawRequest{AffiliateProfileID:profile.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(1)),Channel:"synthetic",Account:"fixture",Status:constants.AffiliateWithdrawStatusPendingReview,RequestKey:&key}
    if err:=repo.CreateWithdraw(&item);err!=nil{t.Fatal(err)}
    duplicate:=item;duplicate.ID=0
    if err:=repo.CreateWithdraw(&duplicate);err==nil{t.Fatal("duplicate non-null key accepted")}
}

// Emulate the pre-key table shape in an isolated SQLite DB; no production
// database is touched and legacy rows are never back-filled with guessed IDs.
func TestAffiliateWithdrawIdentityNullableLegacyMigration(t *testing.T){
    _,db:=setupAffiliateServiceTest(t)
    user:=createAffiliateTestUser(t,db,"legacy-migration@example.invalid")
    profile:=createAffiliateTestProfile(t,db,user.ID,"legacy-migration",constants.AffiliateProfileStatusActive)
    oldSchema:="CREATE TABLE affiliate_withdraw_requests (id integer primary key, affiliate_profile_id integer not null, amount decimal(20,2) not null default 0, channel varchar(50) not null, account varchar(255) not null, status varchar(32) not null, reject_reason varchar(255), processed_by integer, processed_at datetime, created_at datetime, updated_at datetime, deleted_at datetime)"
    if err:=db.Exec(oldSchema).Error;err!=nil{t.Fatal(err)}
    for i:=1;i<=2;i++{if err:=db.Exec("INSERT INTO affiliate_withdraw_requests(id,affiliate_profile_id,amount,channel,account,status) VALUES (?,?,?,?,?,?)",i,profile.ID,7,"synthetic","fixture",constants.AffiliateWithdrawStatusPendingReview).Error;err!=nil{t.Fatal(err)}}
    if err:=db.AutoMigrate(&models.AffiliateWithdrawRequest{});err!=nil{t.Fatal(err)}
    if !db.Migrator().HasIndex(&models.AffiliateWithdrawRequest{},"idx_affiliate_withdraw_request_key"){t.Fatal("unique index missing")}
    var rows []models.AffiliateWithdrawRequest
    if err:=db.Order("id").Find(&rows).Error;err!=nil||len(rows)!=2{t.Fatalf("legacy rows missing %d %v",len(rows),err)}
    for i,r:=range rows{if r.ID!=uint(i+1)||r.RequestKey!=nil||r.RequestDigest!=""||r.Amount.StringFixed(2)!="7.00"{t.Fatalf("legacy row changed %#v",r)}}
    key:="fixture-migration-key";request:=models.AffiliateWithdrawRequest{AffiliateProfileID:profile.ID,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(1)),Channel:"synthetic",Account:"fixture",Status:constants.AffiliateWithdrawStatusPendingReview,RequestKey:&key}
    if err:=db.Create(&request).Error;err!=nil{t.Fatal(err)}
    duplicate:=request;duplicate.ID=0
    if err:=db.Create(&duplicate).Error;err==nil{t.Fatal("post-migration non-null duplicate accepted")}

    // A later application startup must not rewrite legacy NULL identities or
    // remove the permanent non-financial fence when AutoMigrate runs again.
    fenceKey := "fixture-permanent-abandon-fence"
    if err := db.Exec("INSERT INTO affiliate_withdraw_requests (affiliate_profile_id, request_key, request_digest, amount, channel, account, status, deleted_at) VALUES (?, ?, ?, 0, '', '', ?, CURRENT_TIMESTAMP)", profile.ID, fenceKey, "withdraw_abandon_fence_v1", "abandoned_before_submit").Error; err != nil {
        t.Fatal(err)
    }
    fenceID := uint(0)
    if err := db.Raw("SELECT id FROM affiliate_withdraw_requests WHERE request_key = ?", fenceKey).Scan(&fenceID).Error; err != nil || fenceID == 0 {
        t.Fatalf("abandon fence fixture missing: id=%d err=%v", fenceID, err)
    }
    if err := db.AutoMigrate(&models.AffiliateWithdrawRequest{}); err != nil {
        t.Fatalf("repeated AutoMigrate failed: %v", err)
    }
    var legacyNullRows int64
    if err := db.Model(&models.AffiliateWithdrawRequest{}).Where("request_key IS NULL AND request_digest IS NULL").Count(&legacyNullRows).Error; err != nil || legacyNullRows != 2 {
        t.Fatalf("repeated migration changed legacy NULL identities: count=%d err=%v", legacyNullRows, err)
    }
    var retainedFence models.AffiliateWithdrawRequest
    if err := db.Unscoped().First(&retainedFence, fenceID).Error; err != nil ||
        retainedFence.RequestKey == nil || *retainedFence.RequestKey != fenceKey ||
        retainedFence.RequestDigest != "withdraw_abandon_fence_v1" || !retainedFence.DeletedAt.Valid ||
        retainedFence.Status != "abandoned_before_submit" {
        t.Fatalf("repeated migration changed permanent abandon fence: %#v err=%v", retainedFence, err)
    }
    if !db.Migrator().HasIndex(&models.AffiliateWithdrawRequest{}, "idx_affiliate_withdraw_request_key") {
        t.Fatal("repeated migration removed unique request-key index")
    }
}

func TestAffiliateWithdrawStableScopeMatchesUserIdentity(t *testing.T){
    a:=affiliateWithdrawScope(11)
    if len(a)!=64||a!=affiliateWithdrawScope(11)||a==affiliateWithdrawScope(12){t.Fatal("withdrawal scope is not stable per authenticated actor")}
}

func TestValidateAffiliateWithdrawRequestIDCanonicalContract(t *testing.T) {
    cases := []struct {
        name string
        value string
        valid bool
    }{
        {name:"canonical lowercase UUID", value:"7f16f8a3-0c35-4d05-a3fc-bb39418710b1", valid:true},
        {name:"uppercase UUID normalizes", value:"7F16F8A3-0C35-4D05-A3FC-BB39418710B1", valid:true},
        {name:"surrounding whitespace normalizes", value:"  7f16f8a3-0c35-4d05-a3fc-bb39418710b1  ", valid:true},
        {name:"empty", value:"", valid:false},
        {name:"whitespace only", value:"   ", valid:false},
        {name:"nil UUID", value:"00000000-0000-0000-0000-000000000000", valid:false},
        {name:"missing hyphens", value:"7f16f8a30c354d05a3fcbb39418710b1", valid:false},
        {name:"truncated UUID", value:"7f16f8a3-0c35-4d05-a3fc", valid:false},
        {name:"non UUID", value:"not-a-uuid", valid:false},
    }
    for _,tc:=range cases {
        t.Run(tc.name,func(t *testing.T) {
            err:=ValidateAffiliateWithdrawRequestID(tc.value)
            if tc.valid && err!=nil { t.Fatalf("valid request ID rejected: %v",err) }
            if !tc.valid && !errors.Is(err,ErrAffiliateWithdrawRequestInvalid) { t.Fatalf("invalid request ID error=%v",err) }
        })
    }
}

// The ORM model is the migration source of truth. Keep both identity columns
// nullable so historical rows with no keyed identity survive AutoMigrate.
func TestAffiliateWithdrawIdentityORMColumnsRemainNullable(t *testing.T) {
    _, db := setupAffiliateServiceTest(t)
    if err := db.AutoMigrate(&models.AffiliateWithdrawRequest{}); err != nil {
        t.Fatal(err)
    }
    columns, err := db.Migrator().ColumnTypes(&models.AffiliateWithdrawRequest{})
    if err != nil {
        t.Fatal(err)
    }
    expected := map[string]bool{"request_key": false, "request_digest": false}
    for _, column := range columns {
        name := strings.ToLower(column.Name())
        if _, ok := expected[name]; !ok {
            continue
        }
        nullable, known := column.Nullable()
        if !known || !nullable {
            t.Errorf("%s must be nullable in ORM-generated schema (nullable=%v known=%v)", name, nullable, known)
        }
        length, lengthKnown := column.Length()
        if !lengthKnown || length != 64 {
            t.Errorf("%s must be VARCHAR(64) in ORM-generated schema (length=%d known=%v)", name, length, lengthKnown)
        }
        expected[name] = true
    }
    for name, found := range expected {
        if !found {
            t.Errorf("ORM-generated schema is missing %s", name)
        }
    }
}

