package admin

import (
    "encoding/json"
    "crypto/sha256"
    "encoding/hex"
    "fmt"
    "net/http/httptest"
    "testing"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/service"
    "github.com/gin-gonic/gin"
    "github.com/shopspring/decimal"
)

func fixtureAdminRefundRequestKey(adminID uint,requestID string)string{
    key:=sha256.Sum256([]byte(fmt.Sprintf("admin-refund:%d:%s",adminID,requestID)))
    return hex.EncodeToString(key[:])
}
func TestAdminGetOrderReceiptOnlyNoLazyMutationOrForeignEvidence(t *testing.T){
    h,db:=setupAdminOrderRefundHandlerTest(t)
    fixture:=seedAdminOrderRefundData(t,db)
    // Synthetic manual operation; use a fresh eligible order rather than a
    // fixture that may be expired by the configured refund window.
    order:=models.Order{OrderNo:"receipt-route-fixture",UserID:fixture.MemberUserID,Status:constants.OrderStatusCompleted,Currency:"CNY",TotalAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100))}
    if err:=db.Create(&order).Error;err!=nil{t.Fatal(err)}
    key:="7f16f8a3-0c35-4d05-a3fc-bb39418710a6"
    // A database-level committed fixture means the status route is tested
    // independently of the POST. Service tests exercise actual commit.
    identityKey:=fixtureAdminRefundRequestKey(11,key)
    rec:=models.OrderRefundRecord{OrderID:order.ID,UserID:fixture.MemberUserID,Type:constants.OrderRefundTypeManual,Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Currency:"CNY",RequestKey:&identityKey,RequestDigest:"fixture"}
    if err:=db.Create(&rec).Error;err!=nil{t.Fatal(err)}
    // OrderService is deliberately nil: a receipt GET must never call
    // the normal order read with lazy writes.
    for _,case_:=range []struct{name string; actor uint; order uint; id string; want bool; error bool}{
        {"exact",11,order.ID,key,true,false},
        {"foreign admin",12,order.ID,key,false,false},
        {"foreign order",11,fixture.GuestOrderID,key,false,false},
        {"unknown",11,order.ID,"8f16f8a3-0c35-4d05-a3fc-bb39418710a6",false,false},
        {"malformed",11,order.ID,"invalid",false,true},
        {"empty",11,order.ID,"",false,true},
        {"duplicate",11,order.ID,key+"&refund_request_id="+key,false,true},
        {"unauthenticated",0,order.ID,key,false,true},
    }{
        t.Run(case_.name,func(t *testing.T){
            w:=httptest.NewRecorder()
            c,_:=gin.CreateTestContext(w)
            c.Request=httptest.NewRequest("GET",fmt.Sprintf("/admin/orders/%d?refund_request_id=%s",case_.order,case_.id),nil)
            c.Params=gin.Params{{Key:"id",Value:fmt.Sprint(case_.order)}}
            if case_.actor>0{c.Set("admin_id",case_.actor)}
            h.AdminGetOrder(c)
            if w.Header().Get("Cache-Control")!="no-store"{t.Fatal("receipt response cacheable")}
            var result struct{Code int `json:"status_code"`;Data struct{Receipt *service.AdminRefundRequestReceipt `json:"refund_request_receipt"`} `json:"data"`}
            if err:=json.Unmarshal(w.Body.Bytes(),&result);err!=nil{t.Fatal(err)}
            if case_.error { if result.Code==0{t.Fatalf("invalid query succeeded: %s",w.Body.String())};return }
            if result.Code!=0{t.Fatalf("query failed: %s",w.Body.String())}
            if case_.want { if result.Data.Receipt==nil||result.Data.Receipt.RefundRecordID!=rec.ID||result.Data.Receipt.RequestID!=key||result.Data.Receipt.OrderID!=order.ID{t.Fatalf("wrong receipt: %s",w.Body.String())} }
            if !case_.want&&result.Data.Receipt!=nil{t.Fatalf("foreign/unknown evidence: %s",w.Body.String())}
        })
    }
}
