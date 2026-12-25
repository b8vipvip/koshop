package service

import(
    "errors"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

func TestWalletPaymentRollsBackWhenFiniteStockCannotBeConsumed(t *testing.T){
    svc,db:=setupPaymentServiceWalletTest(t)
    createTestUser(t,db,881)
    order:=createTestOrder(t,db,881,"ci-missing-reservation",decimal.NewFromInt(20))
    sku:=&models.ProductSKU{ProductID:1,SKUCode:"ci-missing-reservation",ManualStockTotal:1}
    if err:=db.Create(sku).Error;err!=nil{t.Fatal(err)}
    item:=&models.OrderItem{OrderID:order.ID,ProductID:1,SKUID:sku.ID,TitleJSON:models.JSON{"en-US":"fixture"},Quantity:2,FulfillmentType:constants.FulfillmentTypeManual}
    if err:=db.Create(item).Error;err!=nil{t.Fatal(err)}
    account:=&models.WalletAccount{UserID:881,Balance:models.NewMoneyFromDecimal(decimal.NewFromInt(100))}
    if err:=db.Create(account).Error;err!=nil{t.Fatal(err)}
    pay:=func()(*CreatePaymentResult,error){return svc.CreatePayment(CreatePaymentInput{OrderID:order.ID,UseBalance:true})}
    if result,err:=pay();result!=nil||!errors.Is(err,ErrManualStockInsufficient){t.Fatalf("paid without enough locked or available stock: %v",err)}
    var current models.Order
    if err:=db.First(&current,order.ID).Error;err!=nil||current.Status!=constants.OrderStatusPendingPayment||current.WalletPaidAmount.Decimal.GreaterThan(decimal.Zero){t.Fatal("order mutation escaped rollback")}
    var currentAccount models.WalletAccount
    if err:=db.First(&currentAccount,account.ID).Error;err!=nil||!currentAccount.Balance.Decimal.Equal(decimal.NewFromInt(100)){t.Fatal("debit escaped rollback")}
    for _,m:=range []interface{}{&models.Payment{},&models.WalletTransaction{}}{var n int64;if err:=db.Model(m).Count(&n).Error;err!=nil||n!=0{t.Fatalf("uncommitted payment escaped rollback: %T",m)}}
    if err:=db.Model(&models.ProductSKU{}).Where("id = ?",sku.ID).UpdateColumn("manual_stock_total",10).Error;err!=nil{t.Fatal(err)}
    if affected,err:=repository.NewProductSKURepository(db).ReserveManualStock(sku.ID,2);err!=nil||affected!=1{t.Fatal("fixture reservation failed")}
    if result,err:=pay();err!=nil||result==nil||!result.OrderPaid{t.Fatalf("valid reserved payment failed: %v",err)}
    var stock models.ProductSKU
    if err:=db.First(&stock,sku.ID).Error;err!=nil||stock.ManualStockTotal!=8||stock.ManualStockLocked!=0||stock.ManualStockSold!=2{t.Fatal("reserved stock not consumed exactly once")}
    if err:=db.First(&currentAccount,account.ID).Error;err!=nil||!currentAccount.Balance.Decimal.Equal(decimal.NewFromInt(80)){t.Fatal("valid reservation not debited once")}
}

func TestReleaseStockFailureRollsBackEarlierSKUInSameTransaction(t *testing.T){
    _,db:=setupPaymentServiceWalletTest(t)
    a:=&models.ProductSKU{ProductID:1,SKUCode:"ci-a",ManualStockTotal:8,ManualStockLocked:2}
    b:=&models.ProductSKU{ProductID:1,SKUCode:"ci-b",ManualStockTotal:10}
    for _,sku:=range []*models.ProductSKU{a,b}{if err:=db.Create(sku).Error;err!=nil{t.Fatal(err)}}
    items:=[]models.OrderItem{{ProductID:1,SKUID:b.ID,Quantity:2,FulfillmentType:constants.FulfillmentTypeManual},{ProductID:1,SKUID:a.ID,Quantity:2,FulfillmentType:constants.FulfillmentTypeManual}}
    err:=db.Transaction(func(tx *gorm.DB)error{return releaseManualStockByItems(repository.NewProductRepository(tx),repository.NewProductSKURepository(tx),items)})
    if !errors.Is(err,ErrManualStockInsufficient){t.Fatalf("missing reservation was not rejected: %v",err)}
    var current models.ProductSKU
    if err:=db.First(&current,a.ID).Error;err!=nil||current.ManualStockTotal!=8||current.ManualStockLocked!=2{t.Fatal("earlier release escaped rollback")}
}

func TestLegacyUnreservedOrderCanConsumeAvailableFiniteStock(t *testing.T){
    _,db:=setupPaymentServiceWalletTest(t)
    sku:=&models.ProductSKU{ProductID:1,SKUCode:"ci-legacy-available",ManualStockTotal:10}
    if err:=db.Create(sku).Error;err!=nil{t.Fatal(err)}
    items:=[]models.OrderItem{{ProductID:1,SKUID:sku.ID,Quantity:2,FulfillmentType:constants.FulfillmentTypeManual}}
    err:=db.Transaction(func(tx *gorm.DB)error{return consumeManualStockByItems(repository.NewProductRepository(tx),repository.NewProductSKURepository(tx),items)})
    if err!=nil{t.Fatalf("legacy fallback consumption rejected: %v",err)}
    var current models.ProductSKU
    if err:=db.First(&current,sku.ID).Error;err!=nil||current.ManualStockTotal!=8||current.ManualStockLocked!=0||current.ManualStockSold!=2{t.Fatal("legacy fallback did not consume available stock")}
}
