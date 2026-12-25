package service

import (
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
    "github.com/shopspring/decimal"
)

func TestPaidOrderCallbackEventCommitsWithoutQueueAndRollsBackWithOrder(t *testing.T){
    for _,failStage:=range []bool{false,true}{
        name:="no-queue";if failStage{name="stage-failure"}
        t.Run(name,func(t *testing.T){
            svc,db:=setupPaymentServiceWalletTest(t)
            if err:=db.AutoMigrate(&models.DownstreamOrderRef{});err!=nil{t.Fatal(err)}
            createTestUser(t,db,861)
            order:=createTestOrder(t,db,861,"stage-"+name,decimal.NewFromInt(50))
            refs:=repository.NewDownstreamOrderRefRepository(db)
            ref:=&models.DownstreamOrderRef{OrderID:order.ID,ApiCredentialID:1,DownstreamOrderNo:"downstream-"+name,CallbackURL:"https://example.invalid/callback",CallbackStatus:constants.CallbackStatusPending}
            if err:=refs.Create(ref);err!=nil{t.Fatal(err)}
            // Queue and transport deliberately unavailable; only the database
            // transaction may persist the outbox.
            svc.downstreamCallbackSvc=NewDownstreamCallbackService(refs,repository.NewOrderRepository(db),nil,nil)
            payment:=&models.Payment{OrderID:order.ID,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",InteractionMode:"redirect",Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(50)),Currency:"CNY",Status:constants.PaymentStatusPending}
            if err:=db.Create(payment).Error;err!=nil{t.Fatal(err)}
            if failStage{
                if err:=db.Exec("CREATE TRIGGER fail_paid_event BEFORE UPDATE OF callback_revision ON downstream_order_refs BEGIN SELECT RAISE(ABORT,'fixture outbox failure'); END").Error;err!=nil{t.Fatal(err)}
            }
            input:=PaymentCallbackInput{PaymentID:payment.ID,OrderNo:order.OrderNo,ChannelID:1,Status:constants.PaymentStatusSuccess,Amount:payment.Amount,Currency:"CNY"}
            result,err:=svc.HandleCallback(input)
            var current models.Order;var currentPayment models.Payment
            if lookupErr:=db.First(&current,order.ID).Error;lookupErr!=nil{t.Fatal(lookupErr)}
            if lookupErr:=db.First(&currentPayment,payment.ID).Error;lookupErr!=nil{t.Fatal(lookupErr)}
            saved,lookupErr:=refs.GetByID(ref.ID);if lookupErr!=nil||saved==nil{t.Fatal(lookupErr)}
            if failStage{
                if err==nil||result!=nil||current.Status!=constants.OrderStatusPendingPayment||currentPayment.Status!=constants.PaymentStatusPending||saved.CallbackRevision!=0{t.Fatal("outbox failure did not roll back business transition")}
                return
            }
            if err!=nil||result==nil||current.Status!=constants.OrderStatusPaid||currentPayment.Status!=constants.PaymentStatusSuccess||saved.CallbackRevision!=1||saved.CallbackNextAt==nil||saved.CallbackEventKey==""{t.Fatalf("paid event not durable without queue: %v",err)}
            if _,err:=svc.HandleCallback(input);err!=nil{t.Fatal(err)}
            again,err:=refs.GetByID(ref.ID);if err!=nil||again==nil||again.CallbackRevision!=1||again.CallbackEventKey!=saved.CallbackEventKey{t.Fatal("duplicate receipt restaged event")}
        })
    }
}
