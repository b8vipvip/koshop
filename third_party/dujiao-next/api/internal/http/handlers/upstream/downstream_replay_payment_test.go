package upstream

import (
    "encoding/json"
    "net/http"
    "net/http/httptest"
    "testing"
    "time"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/provider"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/service"
    "github.com/gin-gonic/gin"
    "github.com/glebarez/sqlite"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

func TestExactDownstreamReplayResumesExistingWalletOrderOnlyOnce(t *testing.T){
    db,err:=gorm.Open(sqlite.Open(":memory:"),&gorm.Config{DisableForeignKeyConstraintWhenMigrating:true})
    if err!=nil{t.Fatal(err)}
    pool,err:=db.DB();if err!=nil{t.Fatal(err)}
    pool.SetMaxOpenConns(1);t.Cleanup(func(){_ = pool.Close()})
    if err:=db.AutoMigrate(&models.User{},&models.ApiCredential{},&models.Order{},&models.OrderItem{},&models.Fulfillment{},&models.DownstreamOrderRef{},&models.Product{},&models.ProductSKU{},&models.PaymentChannel{},&models.Payment{},&models.WalletAccount{},&models.WalletTransaction{},&models.WalletRechargeOrder{});err!=nil{t.Fatal(err)}
    user:=&models.User{Email:"ci-replay@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
    if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
    cred:=&models.ApiCredential{UserID:user.ID,ApiKey:"ci-replay-key",ApiSecret:"ci-replay-secret",Status:constants.ApiCredentialStatusApproved,IsActive:true}
    creds:=repository.NewApiCredentialRepository(db)
    if err:=creds.Create(cred);err!=nil{t.Fatal(err)}
    proof,err:=creds.GetByApiKey(cred.ApiKey);if err!=nil||proof==nil{t.Fatal(err)}
    total:=models.NewMoneyFromDecimal(decimal.NewFromInt(20))
    account:=&models.WalletAccount{UserID:user.ID,Balance:models.NewMoneyFromDecimal(decimal.NewFromInt(100))}
    if err:=db.Create(account).Error;err!=nil{t.Fatal(err)}
    expires:=time.Now().Add(time.Hour)
    root:=&models.Order{UserID:user.ID,OrderNo:"ci-root",Status:constants.OrderStatusPendingPayment,Currency:"CNY",TotalAmount:total,OriginalAmount:total,OnlinePaidAmount:total,ExpiresAt:&expires}
    orders:=repository.NewOrderRepository(db)
    if err:=orders.Create(root,nil);err!=nil{t.Fatal(err)}
    sku:=&models.ProductSKU{ProductID:1,SKUCode:"ci-replay",ManualStockTotal:8,ManualStockLocked:2}
    if err:=db.Create(sku).Error;err!=nil{t.Fatal(err)}
    child:=&models.Order{UserID:user.ID,ParentID:&root.ID,OrderNo:"ci-child",Status:constants.OrderStatusPendingPayment,Currency:"CNY",TotalAmount:total,OriginalAmount:total,OnlinePaidAmount:total,ExpiresAt:&expires}
    item:=models.OrderItem{ProductID:1,SKUID:sku.ID,TitleJSON:models.JSON{"en-US":"fixture"},Quantity:2,FulfillmentType:constants.FulfillmentTypeManual}
    if err:=orders.Create(child,[]models.OrderItem{item});err!=nil{t.Fatal(err)}
    ref:=&models.DownstreamOrderRef{OrderID:root.ID,ApiCredentialID:cred.ID,DownstreamOrderNo:"ci-ref",TraceID:"original-trace",CallbackURL:"https://example.invalid/callback"}
    refs:=repository.NewDownstreamOrderRefRepository(db);if err:=refs.Create(ref);err!=nil{t.Fatal(err)}
    wallets:=repository.NewWalletRepository(db)
    walletSvc:=service.NewWalletService(wallets,orders,repository.NewOrderRefundRecordRepository(db),repository.NewUserRepository(db),nil,nil)
    payments:=service.NewPaymentService(service.PaymentServiceOptions{OrderRepo:orders,ProductRepo:repository.NewProductRepository(db),ProductSKURepo:repository.NewProductSKURepository(db),PaymentRepo:repository.NewPaymentRepository(db),ChannelRepo:repository.NewPaymentChannelRepository(db),WalletRepo:wallets,WalletService:walletSvc,ExpireMinutes:15})
    h:=New(&provider.Container{OrderRepo:orders,ApiCredentialRepo:creds,PaymentService:payments},refs)
    req:=createOrderRequest{SKUID:sku.ID,Quantity:2,DownstreamOrderNo:ref.DownstreamOrderNo,TraceID:"retry-trace",CallbackURL:ref.CallbackURL}
    replay:=func(p *models.ApiCredential,r createOrderRequest)(int,map[string]interface{}){
        t.Helper()
        w:=httptest.NewRecorder()
        c,_:=gin.CreateTestContext(w);c.Request=httptest.NewRequest(http.MethodPost,"/synthetic",nil)
        if !h.respondExistingDownstreamOrder(c,p,r){t.Fatal("existing receipt lost")}
        var body map[string]interface{};if err:=json.Unmarshal(w.Body.Bytes(),&body);err!=nil{t.Fatal(err)}
        return w.Code,body
    }
    check:=func(balance int64,paymentsN,locked,sold int){
        t.Helper()
        var a models.WalletAccount
        if err:=db.First(&a,account.ID).Error;err!=nil||!a.Balance.Decimal.Equal(decimal.NewFromInt(balance)){t.Fatal("unexpected wallet balance")}
        for _,m:=range []interface{}{&models.Payment{},&models.WalletTransaction{}}{var n int64;if err:=db.Model(m).Count(&n).Error;err!=nil||n!=int64(paymentsN){t.Fatalf("unexpected %T count=%d",m,n)}}
        var persisted models.ProductSKU
        if err:=db.First(&persisted,sku.ID).Error;err!=nil||persisted.ManualStockTotal!=8||persisted.ManualStockLocked!=locked||persisted.ManualStockSold!=sold{t.Fatal("stock reservation/consumption mismatch")}
        for _,q:=range []struct{model interface{};want int64}{{&models.Order{},2},{&models.OrderItem{},1},{&models.DownstreamOrderRef{},1}}{var n int64;if err:=db.Model(q.model).Count(&n).Error;err!=nil||n!=q.want{t.Fatalf("duplicate %T count=%d",q.model,n)}}
    }
    wrong:=req;wrong.Quantity=3
    if code,_:=replay(proof,wrong);code!=http.StatusConflict{t.Fatal("mismatched request accepted")}
    check(100,0,2,0)
    if err:=db.Model(&models.User{}).Where("id = ?",user.ID).UpdateColumn("token_version",1).Error;err!=nil{t.Fatal(err)}
    if code,_:=replay(proof,req);code!=http.StatusForbidden{t.Fatal("retired credential accepted")}
    check(100,0,2,0)
    proof,err=creds.GetByApiKey(cred.ApiKey);if err!=nil||proof==nil{t.Fatal(err)}
    if code,body:=replay(proof,req);code!=http.StatusOK||body["ok"]!=true||body["status"]==constants.OrderStatusPendingPayment{t.Fatalf("pending receipt not recovered: %v",body)}
    check(80,1,0,2)
    if code,body:=replay(proof,req);code!=http.StatusOK||body["ok"]!=true||body["order_no"]!=root.OrderNo{t.Fatalf("replay did not return original receipt: %v",body)}
    check(80,1,0,2)
}
