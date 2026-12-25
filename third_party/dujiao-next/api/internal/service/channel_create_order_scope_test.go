package service

import (
    "errors"
    "testing"

    "github.com/dujiao-next/internal/config"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/queue"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

var errChannelOrderFixtureRollback=errors.New("fixture rollback, no queued tasks")
type channelCreateOrderRepo struct{
    repository.OrderRepository
    before func()error
    rows,locked int64
    sku uint
}
func(r *channelCreateOrderRepo)Transaction(fn func(*gorm.DB)error)error{
    if r.before!=nil{if err:=r.before();err!=nil{return err}}
    return r.OrderRepository.Transaction(func(tx *gorm.DB)error{
        if err:=fn(tx);err!=nil{return err}
        if err:=tx.Model(&models.Order{}).Count(&r.rows).Error;err!=nil{return err}
        var sku models.ProductSKU
        if err:=tx.First(&sku,r.sku).Error;err!=nil{return err}
        r.locked=int64(sku.ManualStockLocked)
        // The actual order creation closure ran, but tests never commit an
        // order or contact a queue, even for the valid authorized control.
        return errChannelOrderFixtureRollback
    })
}
func TestChannelCreateOrderChecksCurrentAuthorityBeforeStockReservation(t *testing.T){
    for _,scenario:=range []string{"identity-transfer","credential-rotation","disabled-client","user-session-change","valid"}{
        t.Run(scenario,func(t *testing.T){
            db:=setupProcurementTestDB(t)
            if err:=db.AutoMigrate(&models.User{},&models.UserOAuthIdentity{},&models.ChannelClient{},&models.Category{},&models.Product{},&models.ProductSKU{},&models.Promotion{});err!=nil{t.Fatal(err)}
            user:=&models.User{Email:"fixture@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
            other:=&models.User{Email:"other@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
            if err:=db.Create(user).Error;err!=nil{t.Fatal(err)}
            if err:=db.Create(other).Error;err!=nil{t.Fatal(err)}
            identity:=&models.UserOAuthIdentity{UserID:user.ID,Provider:constants.UserOAuthProviderTelegram,ProviderUserID:"fixture-user"}
            if err:=db.Create(identity).Error;err!=nil{t.Fatal(err)}
            client:=&models.ChannelClient{Name:"fixture",ChannelType:"telegram",ChannelKey:"fixture-key",ChannelSecret:"fixture-cipher",Status:1}
            if err:=repository.NewChannelClientRepository(db).Create(client);err!=nil{t.Fatal(err)}
            scope:=NewChannelMutationScope(NewChannelCredentialProof(client),user,identity)
            category:=&models.Category{Slug:"fixture",NameJSON:models.JSON{"en-US":"fixture"}}
            if err:=db.Create(category).Error;err!=nil{t.Fatal(err)}
            price:=models.NewMoneyFromDecimal(decimal.NewFromInt(10))
            product:=&models.Product{CategoryID:category.ID,Slug:"fixture",TitleJSON:models.JSON{"en-US":"fixture"},PriceAmount:price,PurchaseType:constants.ProductPurchaseMember,FulfillmentType:constants.FulfillmentTypeManual,IsActive:true}
            if err:=db.Create(product).Error;err!=nil{t.Fatal(err)}
            sku:=&models.ProductSKU{ProductID:product.ID,SKUCode:models.DefaultSKUCode,PriceAmount:price,ManualStockTotal:10,IsActive:true}
            if err:=db.Create(sku).Error;err!=nil{t.Fatal(err)}
            wrapped:=&channelCreateOrderRepo{OrderRepository:repository.NewOrderRepository(db),sku:sku.ID,before:func()error{
                switch scenario{
                case "identity-transfer":return db.Model(identity).Update("user_id",other.ID).Error
                case "credential-rotation":return db.Model(client).Update("channel_secret","replacement-fixture").Error
                case "disabled-client":return db.Model(client).Update("status",0).Error
                case "user-session-change":return db.Model(user).Update("token_version",user.TokenVersion+1).Error
                default:return nil
                }
            }}
            q,err:=queue.NewClient(&config.QueueConfig{Enabled:true,Host:"127.0.0.1",Port:1})
            if err!=nil{t.Fatal(err)};defer q.Close()
            svc:=NewOrderService(OrderServiceOptions{OrderRepo:wrapped,ProductRepo:repository.NewProductRepository(db),ProductSKURepo:repository.NewProductSKURepository(db),PromotionRepo:repository.NewPromotionRepository(db),QueueClient:q,ExpireMinutes:15})
            _,err=svc.CreateOrder(CreateOrderInput{UserID:user.ID,Channel:scope,Items:[]CreateOrderItem{{ProductID:product.ID,SKUID:sku.ID,Quantity:2}}})
            if scenario=="valid"{
                if wrapped.rows!=2||wrapped.locked!=2{t.Fatalf("valid closure failed before order/stock: rows=%d locked=%d err=%v",wrapped.rows,wrapped.locked,err)}
            }else if !errors.Is(err,ErrChannelMutationAuthority)||wrapped.rows!=0||wrapped.locked!=0{t.Fatalf("stale scope allowed order closure: rows=%d locked=%d err=%v",wrapped.rows,wrapped.locked,err)}
            var count int64
            if err:=db.Model(&models.Order{}).Count(&count).Error;err!=nil||count!=0{t.Fatal("test committed an order")}
        })
    }
}
