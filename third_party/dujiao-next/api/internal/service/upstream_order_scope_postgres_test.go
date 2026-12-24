package service

import (
    "errors"
    "fmt"
    "sync"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/dujiao-next/internal/testsupport"
    "gorm.io/gorm"
)

func TestCIPostgresDownstreamOrderAtomicReferenceAndStock(t *testing.T) {
    for _, n := range []int{8,16} {
        t.Run(fmt.Sprintf("callers-%d",n),func(t *testing.T){
            db := testsupport.OpenIsolatedPostgres(t,&models.User{},&models.ApiCredential{},&models.Category{},&models.Product{},&models.ProductSKU{},&models.Order{},&models.OrderItem{},&models.Fulfillment{},&models.DownstreamOrderRef{})
            user := &models.User{Email:"ci-order@example.invalid",PasswordHash:"synthetic",Status:constants.UserStatusActive}
            if err := db.Create(user).Error; err != nil { t.Fatal(err) }
            cred := &models.ApiCredential{UserID:user.ID,ApiKey:"ci-order-key",ApiSecret:"ci-order-secret",Status:constants.ApiCredentialStatusApproved,IsActive:true}
            credentials := repository.NewApiCredentialRepository(db)
            if err := credentials.Create(cred); err != nil { t.Fatal(err) }
            proof,err := credentials.GetByApiKey(cred.ApiKey)
            if err != nil || proof == nil { t.Fatal("missing synthetic credential") }
            category := &models.Category{Slug:"ci-category",NameJSON:models.JSON{"en-US":"fixture"}}
            if err := db.Create(category).Error; err != nil { t.Fatal(err) }
            product := &models.Product{CategoryID:category.ID,Slug:"ci-product",TitleJSON:models.JSON{"en-US":"fixture"},IsActive:true,FulfillmentType:constants.FulfillmentTypeManual}
            if err := db.Create(product).Error; err != nil { t.Fatal(err) }
            sku := &models.ProductSKU{ProductID:product.ID,SKUCode:"ci-sku",ManualStockTotal:10,IsActive:true}
            if err := db.Create(sku).Error; err != nil { t.Fatal(err) }
            orders := repository.NewOrderRepository(db)
            stock := repository.NewProductSKURepository(db)
            save := func(scope *DownstreamOrderScope,orderNo string) error {
                return orders.TransactionSerializable(func(tx *gorm.DB) error {
                    if err := guardDownstreamOrderTx(tx,scope,user.ID); err != nil { return err }
                    root := &models.Order{OrderNo:orderNo,UserID:user.ID,Status:constants.OrderStatusPendingPayment,Currency:"CNY"}
                    txOrders := orders.WithTx(tx)
                    if err := txOrders.Create(root,nil); err != nil { return err }
                    child := &models.Order{OrderNo:orderNo+"-child",ParentID:&root.ID,UserID:user.ID,Status:constants.OrderStatusPendingPayment,Currency:"CNY"}
                    if err := txOrders.Create(child,[]models.OrderItem{{ProductID:product.ID,SKUID:sku.ID,TitleJSON:models.JSON{"en-US":"fixture"},Quantity:2,FulfillmentType:constants.FulfillmentTypeManual}}); err != nil { return err }
                    if affected,err := stock.WithTx(tx).ReserveManualStock(sku.ID,2); err != nil { return err } else if affected != 1 { return ErrManualStockInsufficient }
                    return createDownstreamOrderRefTx(tx,scope,root.ID)
                })
            }
            // Failed reference insertion must roll back root, child, item and stock reservation.
            if err := db.Exec("ALTER TABLE downstream_order_refs ADD CONSTRAINT ci_ref_reject CHECK (downstream_order_no <> 'ci-rejected-ref')").Error; err != nil { t.Fatal(err) }
            if err := save(&DownstreamOrderScope{Credential:proof,OrderNo:"ci-rejected-ref"},"ci-failure"); err == nil { t.Fatal("reference failure was not propagated") } else {
                var sqlerr interface{SQLState() string}
                if !errors.As(err,&sqlerr) || sqlerr.SQLState()!="23514" { t.Fatalf("unexpected failure before reference constraint: %v",err) }
            }
            check := func(wantRoots,wantChildren,wantItems,wantRefs int64,wantStock,wantLocked int) {
                t.Helper()
                checks := []struct{model interface{};where string;want int64}{
                    {&models.Order{},"parent_id IS NULL",wantRoots},{&models.Order{},"parent_id IS NOT NULL",wantChildren},{&models.OrderItem{},"1=1",wantItems},{&models.DownstreamOrderRef{},"1=1",wantRefs},
                }
                for _,c:=range checks {
                    var count int64
                    if err := db.Model(c.model).Where(c.where).Count(&count).Error; err != nil || count != c.want { t.Fatalf("unexpected row count %T: %d, want %d, err=%v",c.model,count,c.want,err) }
                }
                var persisted models.ProductSKU
                if err := db.First(&persisted,sku.ID).Error; err != nil || persisted.ManualStockTotal!=wantStock || persisted.ManualStockLocked!=wantLocked || persisted.ManualStockSold!=0 { t.Fatalf("stock total=%d locked=%d sold=%d err=%v",persisted.ManualStockTotal,persisted.ManualStockLocked,persisted.ManualStockSold,err) }
            }
            check(0,0,0,0,10,0)
            start := make(chan struct{})
            results := make(chan error,n)
            var ready sync.WaitGroup
            ready.Add(n)
            scope := &DownstreamOrderScope{Credential:proof,OrderNo:"ci-same-ref"}
            for i:=0;i<n;i++ { go func(i int){ready.Done();<-start;results<-save(scope,fmt.Sprintf("ci-order-%d",i))}(i) }
            ready.Wait();close(start)
            winners:=0
            for i:=0;i<n;i++ {
                err:=<-results
                if err==nil { winners++;continue }
                if errors.Is(err,ErrDownstreamOrderAlreadyExists){continue}
                var sqlerr interface{SQLState() string}
                if errors.As(err,&sqlerr) && (sqlerr.SQLState()=="40001" || sqlerr.SQLState()=="40P01"){continue}
                t.Errorf("unexpected overlapping request failure: %v",err)
            }
            if winners!=1 { t.Fatalf("expected exactly one order transaction, got %d",winners) }
            check(1,1,1,1,8,2)
            ref,err:=repository.NewDownstreamOrderRefRepository(db).GetByCredentialAndDownstreamNo(cred.ID,scope.OrderNo)
            if err!=nil||ref==nil {t.Fatal("winning reference missing")}
            var root,child models.Order
            if err:=db.First(&root,ref.OrderID).Error;err!=nil||root.ParentID!=nil||root.UserID!=user.ID{t.Fatal("reference not bound to winning root")}
            if err:=db.Where("parent_id = ?",root.ID).First(&child).Error;err!=nil||child.UserID!=user.ID{t.Fatal("child not owned by winning root")}
            if err:=save(scope,"ci-replay");!errors.Is(err,ErrDownstreamOrderAlreadyExists){t.Fatalf("replay not rejected: %v",err)}
            check(1,1,1,1,8,2)
            t.Logf("%d concurrent same-reference requests: exactly one root, child, item, ref and stock reservation; injected ref failure and retry did not consume stock",n)
        })
    }
}
