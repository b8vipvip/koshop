package service
import(
    "testing"
    "fmt"
    "time"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)
func TestAdminRefundCallbackStatusAtomic(t *testing.T){
    for _,mode:=range []string{"wallet","manual"}{
        for _,failure:=range []bool{false,true}{
            name:=mode;if failure{name+="-outbox-failure"}
            t.Run(name,func(t *testing.T){
                wallet,db:=setupWalletServiceTest(t);createTestUser(t,db,861)
                if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
                order:=createTestOrder(t,db,861,"refund-event-"+name,decimal.NewFromInt(100))
                if err:=db.Model(order).Updates(map[string]interface{}{"paid_at":time.Now(),"status":constants.OrderStatusCompleted}).Error;err!=nil{t.Fatal(err)}
                orders:=repository.NewOrderRepository(db);refs:=repository.NewDownstreamOrderRefRepository(db)
                ref:=models.DownstreamOrderRef{OrderID:order.ID,ApiCredentialID:1,DownstreamOrderNo:"fixture-"+name,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
                if err:=refs.Create(&ref);err!=nil{t.Fatal(err)}
                cb:=NewDownstreamCallbackService(refs,orders,nil,nil)
                wallet.SetDownstreamCallbackService(cb)
                manual:=NewOrderRefundService(orders,repository.NewUserRepository(db),repository.NewOrderRefundRecordRepository(db),nil,nil)
                manual.SetDownstreamCallbackService(cb)
                if failure{if err:=db.Exec("CREATE TRIGGER fail_refund_event BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'synthetic outbox failure'); END").Error;err!=nil{t.Fatal(err)}}
                key:="7f16f8a3-0c35-4d05-a3fc-bb39418710a7"
                amount:=models.NewMoneyFromDecimal(decimal.NewFromInt(20))
                call:=func()error{if mode=="wallet"{_,_,_,err:=wallet.AdminRefundToWallet(AdminRefundToWalletInput{AdminID:11,RequestID:key,OrderID:order.ID,Amount:amount});return err};_,_,err:=manual.AdminManualRefund(AdminManualRefundInput{AdminID:11,RequestID:key,OrderID:order.ID,Amount:amount});return err}
                err:=call()
                var current models.Order;var records,ledger int64
                if e:=db.First(&current,order.ID).Error;e!=nil{t.Fatal(e)}
                if e:=db.Model(&models.OrderRefundRecord{}).Count(&records).Error;e!=nil{t.Fatal(e)}
                if e:=db.Model(&models.WalletTransaction{}).Count(&ledger).Error;e!=nil{t.Fatal(e)}
                saved,e:=refs.GetByID(ref.ID);if e!=nil||saved==nil{t.Fatal(e)}
                if failure{
                    if err==nil||records!=0||ledger!=0||current.Status!=constants.OrderStatusCompleted||saved.CallbackRevision!=0{t.Fatal("outbox failure did not rollback refund, wallet and receipt")}
                    return
                }
                if err!=nil||records!=1||saved.CallbackRevision!=1||saved.CallbackNextAt==nil||current.Status!=constants.OrderStatusPartiallyRefunded{t.Fatalf("missing durable refund callback: %#v %v",saved,err)}
                if err:=call();err!=nil{t.Fatal(err)}
                replay,e:=refs.GetByID(ref.ID);if e!=nil||replay.CallbackRevision!=1{t.Fatalf("replay advanced revision: %#v %v",replay,e)}
            })
        }
    }
}

func TestAdminRefundCallbackFamilyOnlyChangedReferences(t *testing.T){
    for _,scenario:=range []string{"root-cascade","leaf-refund","leaf-outbox-fails"}{
        t.Run(scenario,func(t *testing.T){
            wallet,db:=setupWalletServiceTest(t);createTestUser(t,db,861)
            if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            root:=createTestOrder(t,db,861,"event-root-"+scenario,decimal.NewFromInt(100))
            a:=createTestOrder(t,db,861,"event-a-"+scenario,decimal.NewFromInt(60))
            b:=createTestOrder(t,db,861,"event-b-"+scenario,decimal.NewFromInt(40))
            now:=time.Now()
            for _,o:=range []*models.Order{root,a,b}{
                fields:=map[string]interface{}{"status":constants.OrderStatusCompleted,"paid_at":now}
                if o.ID!=root.ID{fields["parent_id"]=root.ID}
                if err:=db.Model(o).Updates(fields).Error;err!=nil{t.Fatal(err)}
            }
            // Root cascade must preserve canceled sibling; a leaf refund
            // changes the root and that leaf, never its untouched sibling.
            if scenario=="root-cascade"{if err:=db.Model(b).Update("status",constants.OrderStatusCanceled).Error;err!=nil{t.Fatal(err)}}
            orders:=repository.NewOrderRepository(db);refs:=repository.NewDownstreamOrderRefRepository(db)
            for _,o:=range []*models.Order{root,a,b}{
                ref:=models.DownstreamOrderRef{OrderID:o.ID,ApiCredentialID:1,DownstreamOrderNo:o.OrderNo,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
                if err:=refs.Create(&ref);err!=nil{t.Fatal(err)}
            }
            cb:=NewDownstreamCallbackService(refs,orders,nil,nil)
            wallet.SetDownstreamCallbackService(cb)
            if scenario=="leaf-outbox-fails"{if err:=db.Exec(fmt.Sprintf("CREATE TRIGGER fail_leaf_refund_event BEFORE UPDATE OF callback_revision ON downstream_order_refs WHEN OLD.order_id = %d BEGIN SELECT RAISE(ABORT,'synthetic leaf outbox failure'); END",a.ID)).Error;err!=nil{t.Fatal(err)}
            }
            target:=a.ID;if scenario=="root-cascade"{target=root.ID}
            key:="7f16f8a3-0c35-4d05-a3fc-bb39418710a8"
            _,_,_,err:=wallet.AdminRefundToWallet(AdminRefundToWalletInput{AdminID:11,RequestID:key,OrderID:target,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(20))})
            want:=uint64(1);if scenario=="leaf-outbox-fails"{want=0;if err==nil{t.Fatal("failed leaf outbox accepted")}}else if err!=nil{t.Fatal(err)}
            for _,o:=range []*models.Order{root,a,b}{
                ref,err:=refs.GetByOrderID(o.ID);if err!=nil||ref==nil{t.Fatal(err)}
                expected:=want;if o.ID==b.ID{expected=0}
                if ref.CallbackRevision!=expected{t.Fatalf("order %d callback revision %d want %d",o.ID,ref.CallbackRevision,expected)}
                var current models.Order
                if err:=db.First(&current,o.ID).Error;err!=nil{t.Fatal(err)}
                if scenario=="leaf-outbox-fails"&&current.Status!=constants.OrderStatusCompleted{t.Fatal("family status not rolled back")}
                if scenario=="root-cascade"&&o.ID==b.ID&&current.Status!=constants.OrderStatusCanceled{t.Fatal("canceled sibling resurrected")}
            }
            var count int64;if err:=db.Model(&models.OrderRefundRecord{}).Count(&count).Error;err!=nil||count!=int64(want){t.Fatalf("receipt count=%d %v",count,err)}
        })
    }
}
