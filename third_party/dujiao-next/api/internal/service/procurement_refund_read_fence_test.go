package service

import (
    "encoding/json"
    "net/http"
    "net/http/httptest"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/repository"
)

func TestProcurementRefundReadFencesDelayedAndForeignReceipts(t *testing.T){
    for _,scenario:=range []string{"late-partial-after-full","late-partial-after-cancel","foreign-order","credential-rotation","remote-ref-reassigned","valid"}{
        t.Run(scenario,func(t *testing.T){
            db:=setupProcurementTestDB(t)
            order:=createProcTestOrder(t,db,"fixture-"+scenario,constants.OrderStatusDelivered,constants.FulfillmentTypeUpstream)
            var conn *models.SiteConnection
            var proc *models.ProcurementOrder
            server:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
                id:=uint(999);no:="UP-999"
                var err error
                switch scenario{
                case "late-partial-after-full":err=db.Model(proc).Update("status",constants.ProcurementStatusRefunded).Error
                case "late-partial-after-cancel":err=db.Model(proc).Update("status",constants.ProcurementStatusCanceled).Error
                case "foreign-order":id=998;no="OTHER"
                case "credential-rotation":err=db.Model(conn).Update("api_secret","rotated-synthetic-fixture").Error
                case "remote-ref-reassigned":err=db.Model(proc).Update("upstream_order_no","REPLACED").Error
                }
                if err!=nil{t.Error(err);w.WriteHeader(500);return}
                w.Header().Set("Content-Type","application/json")
                _=json.NewEncoder(w).Encode(map[string]any{"order_id":id,"order_no":no,"status":"partially_refunded","currency":"CNY","refunded_amount":"10.00","refund_records":[]map[string]any{{"id":12,"amount":"10.00","currency":"CNY"}}})
            }))
            defer server.Close()
            connSvc:=NewSiteConnectionService(repository.NewSiteConnectionRepository(db),"test-key",t.TempDir())
            var err error
            conn,err=connSvc.Create(CreateConnectionInput{Name:"fixture",BaseURL:server.URL,ApiKey:"fixture-key",ApiSecret:"fixture-secret",Protocol:constants.ConnectionProtocolDujiaoNext})
            if err!=nil{t.Fatal(err)}
            proc=createTestProcurementOrder(t,db,conn.ID,order.ID,order.OrderNo,constants.ProcurementStatusFulfilled)
            if err:=db.Model(proc).Updates(map[string]any{"upstream_order_id":uint(999),"upstream_order_no":"UP-999"}).Error;err!=nil{t.Fatal(err)}
            svc:=newTestProcurementService(db,connSvc)
            got,err:=svc.GetByID(proc.ID)
            if err!=nil||got==nil{t.Fatalf("read: %v",err)}
            var stored models.ProcurementOrder
            if err:=db.First(&stored,proc.ID).Error;err!=nil{t.Fatal(err)}
            want:=constants.ProcurementStatusFulfilled
            switch scenario{
            case "late-partial-after-full":want=constants.ProcurementStatusRefunded
            case "late-partial-after-cancel":want=constants.ProcurementStatusCanceled
            case "valid":want=constants.ProcurementStatusPartiallyRefunded
            }
            if stored.Status!=want||got.Status!=want{t.Errorf("stored=%s returned=%s want=%s",stored.Status,got.Status,want)}
            if scenario=="valid"{
                if got.UpstreamRefundedAmount!="10.00"||len(got.UpstreamRefundRecords)!=1{t.Error("valid receipt missing")}
            }else if got.UpstreamRefundedAmount!=""||len(got.UpstreamRefundRecords)!=0{t.Error("stale receipt returned")}
        })
    }
}
