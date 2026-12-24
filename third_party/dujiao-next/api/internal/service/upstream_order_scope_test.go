package service

import(
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/glebarez/sqlite"
    "gorm.io/gorm"
)

func TestUpstreamOrderReferenceTransactionRetainsExactlyOneRootAndRollsBackFailure(t *testing.T){
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{DisableForeignKeyConstraintWhenMigrating:true});if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)}
    pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.User{},&models.ApiCredential{},&models.Order{},&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
    user:=&models.User{Email:"upstream-order@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    repo:=repository.NewApiCredentialRepository(db)
    cred:=&models.ApiCredential{UserID:user.ID,ApiKey:"fixture-order-key",ApiSecret:"fixture-order-secret",Status:constants.ApiCredentialStatusApproved,IsActive:true}
    if err:=repo.Create(cred);err!=nil{t.Fatal(err)}
    proof,err:=repo.GetByApiKey(cred.ApiKey);if err!=nil{t.Fatal(err)}
    scope:=&DownstreamOrderScope{Credential:proof,OrderNo:"fixture-order"}
    orders:=repository.NewOrderRepository(db)
    create:=func(number string)error{
        return orders.TransactionSerializable(func(tx *gorm.DB)error{
            if err:=guardDownstreamOrderTx(tx,scope,user.ID);err!=nil{return err}
            order:=&models.Order{OrderNo:number,UserID:user.ID,Status:constants.OrderStatusPendingPayment,Currency:"CNY"}
            if err:=orders.WithTx(tx).Create(order,nil);err!=nil{return err}
            return createDownstreamOrderRefTx(tx,scope,order.ID)
        })
    }
    if err:=db.Exec("CREATE TRIGGER reject_fixture_ref BEFORE INSERT ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'fixture ref failure'); END").Error;err!=nil{t.Fatal(err)}
    if err:=create("fixture-first");err==nil{t.Fatal("reference failure not propagated")}
    var count int64
    if err:=db.Model(&models.Order{}).Count(&count).Error;err!=nil||count!=0{t.Fatal("untracked order persisted")}
    if err:=db.Exec("DROP TRIGGER reject_fixture_ref").Error;err!=nil{t.Fatal(err)}
    if err:=create("fixture-second");err!=nil{t.Fatal(err)}
    if err:=create("fixture-replay");!errors.Is(err,ErrDownstreamOrderAlreadyExists){t.Fatalf("replay result: %v",err)}
    if err:=db.Model(&models.Order{}).Count(&count).Error;err!=nil||count!=1{t.Fatal("duplicate root persisted")}
    if err:=db.Model(&models.DownstreamOrderRef{}).Count(&count).Error;err!=nil||count!=1{t.Fatal("duplicate reference persisted")}
}
