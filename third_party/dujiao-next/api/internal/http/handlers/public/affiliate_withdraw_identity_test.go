package public

import(
    "bytes"
    "encoding/json"
    "fmt"
    "net/http"
    "net/http/httptest"
    "testing"
    "strings"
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
func TestPublicAffiliateWithdrawExplicitReceipt(t *testing.T){
    db,err:=gorm.Open(sqlite.Open(fmt.Sprintf("file:public_affiliate_%d?mode=memory&cache=shared",time.Now().UnixNano())),&gorm.Config{})
    if err!=nil{t.Fatal(err)}
    if err:=db.AutoMigrate(&models.User{},&models.Setting{},&models.Order{},&models.AffiliateProfile{},&models.AffiliateClick{},&models.AffiliateCommission{},&models.AffiliateWithdrawRequest{});err!=nil{t.Fatal(err)}
    user:=models.User{Email:"public-fixture@example.invalid",PasswordHash:"fixture",Status:constants.UserStatusActive}
    if err:=db.Create(&user).Error;err!=nil{t.Fatal(err)}
    otherUser:=models.User{Email:"public-fixture-other@example.invalid",PasswordHash:"fixture",Status:constants.UserStatusActive}
    if err:=db.Create(&otherUser).Error;err!=nil{t.Fatal(err)}
    profile:=models.AffiliateProfile{UserID:user.ID,AffiliateCode:"fixture-public",Status:constants.AffiliateProfileStatusActive}
    if err:=db.Create(&profile).Error;err!=nil{t.Fatal(err)}
    order:=models.Order{UserID:user.ID,OrderNo:"fixture-public-withdraw",Status:constants.OrderStatusPaid,Currency:"CNY",TotalAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(100))}
    if err:=db.Create(&order).Error;err!=nil{t.Fatal(err)}
    row:=models.AffiliateCommission{AffiliateProfileID:profile.ID,OrderID:order.ID,CommissionType:constants.AffiliateCommissionTypeOrder,BaseAmount:order.TotalAmount,CommissionAmount:models.NewMoneyFromDecimal(decimal.NewFromInt(20)),Status:constants.AffiliateCommissionStatusAvailable}
    if err:=db.Create(&row).Error;err!=nil{t.Fatal(err)}
    settings:=service.NewSettingService(repository.NewSettingRepository(db))
    if _,err:=settings.UpdateAffiliateSetting(service.AffiliateSetting{Enabled:true,CommissionRate:20});err!=nil{t.Fatal(err)}
    svc:=service.NewAffiliateService(repository.NewAffiliateRepository(db),repository.NewUserRepository(db),repository.NewOrderRepository(db),nil,settings)
    handler:=New(&provider.Container{AffiliateService:svc})
    router:=gin.New()
    router.POST("/affiliate/withdraw",func(c *gin.Context){c.Set("user_id",user.ID);handler.ApplyAffiliateWithdraw(c)})
    router.POST("/affiliate/withdraw/abandon",func(c *gin.Context){c.Set("user_id",user.ID);handler.AbandonPendingAffiliateWithdrawal(c)})
    router.GET("/affiliate/withdraw",func(c *gin.Context){c.Set("user_id",user.ID);handler.ListAffiliateWithdraws(c)})
    router.GET("/affiliate/dashboard",func(c *gin.Context){c.Set("user_id",user.ID);handler.GetAffiliateDashboard(c)})
    router.GET("/affiliate/dashboard/anonymous",handler.GetAffiliateDashboard)
    router.GET("/affiliate/withdraw/anonymous",handler.ListAffiliateWithdraws)
    router.POST("/affiliate/withdraw/anonymous",handler.ApplyAffiliateWithdraw)
    router.POST("/affiliate/withdraw/abandon/anonymous",handler.AbandonPendingAffiliateWithdrawal)
    router.GET("/affiliate/commissions",func(c *gin.Context){c.Set("user_id",user.ID);handler.ListAffiliateCommissions(c)})
    router.GET("/affiliate/commissions/anonymous",handler.ListAffiliateCommissions)
    router.POST("/affiliate/open/anonymous",handler.OpenAffiliate)
    router.POST("/affiliate/open",func(c *gin.Context){c.Set("user_id",user.ID);handler.OpenAffiliate(c)})
    router.GET("/affiliate/dashboard/other",func(c *gin.Context){c.Set("user_id",otherUser.ID);handler.GetAffiliateDashboard(c)})
    router.POST("/affiliate/withdraw/other",func(c *gin.Context){c.Set("user_id",otherUser.ID);handler.ApplyAffiliateWithdraw(c)})

    id:="7f16f8a3-0c35-4d05-a3fc-bb39418710b3"
    type envelope struct{StatusCode int `json:"status_code"`;Data struct{ID uint `json:"id"`;RequestID string `json:"request_id"`;Replay bool `json:"request_replay"`} `json:"data"`}
    get:=func(url string)(map[string]any,*httptest.ResponseRecorder){
        w:=httptest.NewRecorder();router.ServeHTTP(w,httptest.NewRequest(http.MethodGet,url,nil));var res map[string]any
        if err:=json.Unmarshal(w.Body.Bytes(),&res);err!=nil{t.Fatal(err)}
        return res,w
    }
    dashboard,dashboardResponse:=get("/affiliate/dashboard")
    if dashboardResponse.Header().Get("Cache-Control")!="no-store"{t.Fatal("storage capability response cacheable")}
    _,commissionResponse:=get("/affiliate/commissions")
    if commissionResponse.Header().Get("Cache-Control")!="no-store"{t.Fatal("commission history response cacheable")}
    openRequest:=httptest.NewRequest(http.MethodPost,"/affiliate/open",nil)
    openResponse:=httptest.NewRecorder();router.ServeHTTP(openResponse,openRequest)
    if openResponse.Header().Get("Cache-Control")!="no-store"{t.Fatal("affiliate enrollment response cacheable")}
    anonymousCommission:=httptest.NewRecorder()
    router.ServeHTTP(anonymousCommission,httptest.NewRequest(http.MethodGet,"/affiliate/commissions/anonymous",nil))
    if anonymousCommission.Header().Get("Cache-Control")!="no-store"{t.Fatal("unauthenticated commission response cacheable")}
    anonymousOpen:=httptest.NewRecorder()
    router.ServeHTTP(anonymousOpen,httptest.NewRequest(http.MethodPost,"/affiliate/open/anonymous",nil))
    if anonymousOpen.Header().Get("Cache-Control")!="no-store"{t.Fatal("unauthenticated enrollment response cacheable")}
    // Every private affiliate finance endpoint must set no-store before
    // authentication, including history, exact receipts, submissions and
    // non-financial abandon fences.
    anonymousDashboard:=httptest.NewRecorder()
    router.ServeHTTP(anonymousDashboard,httptest.NewRequest(http.MethodGet,"/affiliate/dashboard/anonymous",nil))
    if anonymousDashboard.Header().Get("Cache-Control")!="no-store"{t.Fatal("unauthenticated dashboard response cacheable")}
    for _,path:=range []string{"/affiliate/withdraw/anonymous","/affiliate/withdraw/anonymous?request_id="+id} {
        response:=httptest.NewRecorder()
        router.ServeHTTP(response,httptest.NewRequest(http.MethodGet,path,nil))
        if response.Header().Get("Cache-Control")!="no-store"{t.Fatalf("unauthenticated withdrawal read response cacheable: %s",path)}
    }
    anonymousApply:=httptest.NewRecorder()
    router.ServeHTTP(anonymousApply,httptest.NewRequest(http.MethodPost,"/affiliate/withdraw/anonymous",nil))
    if anonymousApply.Header().Get("Cache-Control")!="no-store"{t.Fatal("unauthenticated withdrawal submission response cacheable")}
    anonymousAbandon:=httptest.NewRecorder()
    router.ServeHTTP(anonymousAbandon,httptest.NewRequest(http.MethodPost,"/affiliate/withdraw/abandon/anonymous",nil))
    if anonymousAbandon.Header().Get("Cache-Control")!="no-store"{t.Fatal("unauthenticated withdrawal abandon response cacheable")}
    malformedApply:=httptest.NewRecorder()
    malformedApplyRequest:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw",strings.NewReader("{"))
    malformedApplyRequest.Header.Set("Content-Type","application/json")
    router.ServeHTTP(malformedApply,malformedApplyRequest)
    if malformedApply.Header().Get("Cache-Control")!="no-store"{t.Fatal("malformed withdrawal submission response cacheable")}
    malformedAbandon:=httptest.NewRecorder()
    malformedAbandonRequest:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw/abandon",strings.NewReader("{"))
    malformedAbandonRequest.Header.Set("Content-Type","application/json")
    router.ServeHTTP(malformedAbandon,malformedAbandonRequest)
    if malformedAbandon.Header().Get("Cache-Control")!="no-store"{t.Fatal("malformed withdrawal abandon response cacheable")}
    data,ok:=dashboard["data"].(map[string]any);if !ok{t.Fatalf("dashboard missing data %#v",dashboard)}
    scope,_:=data["withdraw_request_scope"].(string)
    if data["withdraw_request_id_supported"]!=true||len(scope)!=64||data["withdraw_request_scope_version"]!=float64(2)||data["withdraw_request_abandon_supported"]!=true||data["withdraw_request_storage_version"]!=float64(2){t.Fatal("receipt capability missing")}
    unopened,unopenedResponse:=get("/affiliate/dashboard/other")
    if unopenedResponse.Header().Get("Cache-Control")!="no-store"{t.Fatal("unopened dashboard response cacheable")}
    unopenedData,ok:=unopened["data"].(map[string]any);if !ok{t.Fatalf("unopened dashboard missing data %#v",unopened)}
    if unopenedData["opened"]!=false||unopenedData["withdraw_request_storage_version"]!=nil||unopenedData["withdraw_request_scope"]!=nil {
        t.Fatalf("unopened account advertised withdrawal storage capability: %#v",unopenedData)
    }
    call:=func(amount string)envelope{
        body,_:=json.Marshal(map[string]any{"amount":amount,"channel":"synthetic","account":"fixture","request_id":id,"request_storage_version":2,"request_scope":scope})
        req:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw",bytes.NewReader(body));req.Header.Set("Content-Type","application/json")
        w:=httptest.NewRecorder();router.ServeHTTP(w,req)
        if w.Header().Get("Cache-Control")!="no-store"{t.Fatal("withdrawal submission response cacheable")}
        var res envelope
        if err:=json.Unmarshal(w.Body.Bytes(),&res);err!=nil{t.Fatal(err)}
        return res
    }
    // Oversized payout fields and excessive decimal scale must be rejected
    // at the actual HTTP boundary before creating any financial row.
    for i,bad:=range []map[string]string{
        {"amount":"1.0000000000000000000","channel":"synthetic","account":"fixture"},
        {"amount":"1","channel":"synthetic","account":strings.Repeat("x",256)},
        {"amount":"1","channel":strings.Repeat("x",51),"account":"fixture"},
    }{
        bad["request_id"]=fmt.Sprintf("7f16f8a3-0c35-4d05-a3fc-%012x",i+1)
        payload:=map[string]any{"request_storage_version":2,"request_scope":scope};for key,value:=range bad{payload[key]=value};body,_:=json.Marshal(payload);req:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw",bytes.NewReader(body));req.Header.Set("Content-Type","application/json")
        w:=httptest.NewRecorder();router.ServeHTTP(w,req)
        var res envelope;if err:=json.Unmarshal(w.Body.Bytes(),&res);err!=nil{t.Fatal(err)}
        if res.StatusCode==0{t.Errorf("invalid bounded input created withdrawal")}
    }
    legacyBody,_:=json.Marshal(map[string]string{"amount":"7.00","channel":"synthetic","account":"fixture","request_id":id})
    legacyRequest:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw",bytes.NewReader(legacyBody));legacyRequest.Header.Set("Content-Type","application/json")
    legacyResponse:=httptest.NewRecorder();router.ServeHTTP(legacyResponse,legacyRequest)
    if legacyResponse.Header().Get("Cache-Control")!="no-store"{t.Fatal("obsolete-client rejection cacheable")}
    var legacyResult envelope;if err:=json.Unmarshal(legacyResponse.Body.Bytes(),&legacyResult);err!=nil||legacyResult.StatusCode==0{t.Fatal("obsolete storage protocol allowed a withdrawal")}
    for _,badVersion:=range []any{1,3,"2",0,2.5}{
        raw,_:=json.Marshal(map[string]any{"amount":"7.00","channel":"synthetic","account":"fixture","request_id":id,"request_storage_version":badVersion,"request_scope":scope})
        req:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw",bytes.NewReader(raw));req.Header.Set("Content-Type","application/json")
        w:=httptest.NewRecorder();router.ServeHTTP(w,req);var res envelope
        if w.Header().Get("Cache-Control")!="no-store"{t.Fatalf("invalid storage protocol response cacheable: %v",badVersion)}
        if err:=json.Unmarshal(w.Body.Bytes(),&res);err!=nil||res.StatusCode==0{t.Fatalf("invalid storage protocol accepted: %v",badVersion)}
    }
    // The version is a compatibility capability, not a replacement for
    // the exact user request identity. Even a new client must supply an ID.
    for _,badID:=range []string{"","  ","not-a-uuid","00000000-0000-0000-0000-000000000000"}{
        raw,_:=json.Marshal(map[string]any{"amount":"7.00","channel":"synthetic","account":"fixture","request_id":badID,"request_storage_version":2,"request_scope":scope})
        req:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw",bytes.NewReader(raw));req.Header.Set("Content-Type","application/json")
        w:=httptest.NewRecorder();router.ServeHTTP(w,req);var res envelope
        if w.Header().Get("Cache-Control")!="no-store"{t.Fatal("invalid request ID rejection response cacheable")}
        if err:=json.Unmarshal(w.Body.Bytes(),&res);err!=nil||res.StatusCode==0{t.Fatal("missing or invalid explicit withdrawal identity accepted")}
    }
    for _,badScope:=range []string{"",strings.Repeat("b",64),scope+"x"}{
        raw,_:=json.Marshal(map[string]any{"amount":"7.00","channel":"synthetic","account":"fixture","request_id":id,"request_storage_version":2,"request_scope":badScope})
        req:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw",bytes.NewReader(raw));req.Header.Set("Content-Type","application/json")
        w:=httptest.NewRecorder();router.ServeHTTP(w,req);var res envelope
        if w.Header().Get("Cache-Control")!="no-store"{t.Fatal("invalid actor scope rejection response cacheable")}
        if err:=json.Unmarshal(w.Body.Bytes(),&res);err!=nil||res.StatusCode==0{t.Fatal("withdrawal with another or absent actor scope accepted")}
    }

    // A scope issued to one authenticated account must not authorize a
    // delayed request after the browser switches to another account.
    switchedBody,_:=json.Marshal(map[string]any{"amount":"7.00","channel":"synthetic","account":"fixture","request_id":id,"request_storage_version":2,"request_scope":scope})
    switchedRequest:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw/other",bytes.NewReader(switchedBody));switchedRequest.Header.Set("Content-Type","application/json")
    switchedResponse:=httptest.NewRecorder();router.ServeHTTP(switchedResponse,switchedRequest)
    var switchedResult envelope
    if err:=json.Unmarshal(switchedResponse.Body.Bytes(),&switchedResult);err!=nil||switchedResult.StatusCode==0{t.Fatal("account-switched request reused previous account scope")}
    var switchedRows int64
    if err:=db.Model(&models.AffiliateWithdrawRequest{}).Count(&switchedRows).Error;err!=nil||switchedRows!=0{t.Fatal("account-switched request created a financial row")}

    var invalidRows int64;if err:=db.Model(&models.AffiliateWithdrawRequest{}).Count(&invalidRows).Error;err!=nil||invalidRows!=0{t.Fatalf("invalid input created %d financial rows",invalidRows)}
    first:=call("7.00");if first.StatusCode!=0||first.Data.ID==0||first.Data.RequestID!=id||first.Data.Replay{t.Fatalf("invalid first receipt %#v",first)}
    again:=call("7");if again.StatusCode!=0||again.Data.ID!=first.Data.ID||again.Data.RequestID!=id||!again.Data.Replay{t.Fatalf("invalid retry receipt %#v",again)}
    conflict:=call("8");if conflict.StatusCode==0{t.Fatal("changed payload accepted")}

    _,historyResponse:=get("/affiliate/withdraw")
    if historyResponse.Header().Get("Cache-Control")!="no-store"{t.Fatal("withdrawal history response cacheable")}
    result,w:=get("/affiliate/withdraw?request_id="+id)
    if w.Header().Get("Cache-Control")!="no-store"{t.Fatal("receipt response cacheable")}
    receipt:=result["data"].(map[string]any)["withdraw_request_receipt"].(map[string]any)
    if receipt["request_id"]!=id||uint(receipt["id"].(float64))!=first.Data.ID||receipt["account"]!=nil{t.Fatalf("wrong receipt %#v",receipt)}
    unknown,_:=get("/affiliate/withdraw?request_id=7f16f8a3-0c35-4d05-a3fc-bb39418710ff")
    if unknown["data"].(map[string]any)["withdraw_request_receipt"]!=nil{t.Fatal("unknown key resolved")}
    invalid,invalidResponse:=get("/affiliate/withdraw?request_id="+id+"&request_id="+id)
    if invalidResponse.Header().Get("Cache-Control")!="no-store"{t.Fatal("duplicate receipt query rejection response cacheable")}
    if invalid["status_code"]==float64(0){t.Fatal("duplicate query accepted")}
    var count int64;if err:=db.Model(&models.AffiliateWithdrawRequest{}).Count(&count).Error;err!=nil||count!=1{t.Fatal("duplicate withdrawal")}
    abandon:=func(requestID string)(map[string]any,*httptest.ResponseRecorder){
        raw,_:=json.Marshal(map[string]string{"request_id":requestID})
        req:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw/abandon",bytes.NewReader(raw));req.Header.Set("Content-Type","application/json")
        w:=httptest.NewRecorder();router.ServeHTTP(w,req);var body map[string]any
        if err:=json.Unmarshal(w.Body.Bytes(),&body);err!=nil{t.Fatal(err)}
        return body,w
    }
    // A submitted withdrawal is never canceled, even when the caller
    // explicitly attempts to abandon its unresolved request ID.
    committed,w:=abandon(id)
    if w.Header().Get("Cache-Control")!="no-store"{t.Fatal("abandon receipt cacheable")}
    accepted:=committed["data"].(map[string]any)["withdraw_request_receipt"].(map[string]any)
    if accepted["id"]!=float64(first.Data.ID)||accepted["abandoned"]!=nil{t.Fatal("committed withdrawal changed")}
    newID:="7f16f8a3-0c35-4d05-a3fc-bb39418710bd"
    result,w=abandon(newID)
    fence:=result["data"].(map[string]any)["withdraw_request_receipt"].(map[string]any)
    if fence["id"]!=float64(0)||fence["abandoned"]!=true||fence["request_id"]!=newID{t.Fatal("durable abandon proof missing")}
    againProof,_:=get("/affiliate/withdraw?request_id="+newID)
    got:=againProof["data"].(map[string]any)["withdraw_request_receipt"].(map[string]any)
    if got["abandoned"]!=true||got["id"]!=float64(0){t.Fatal("read-only fence proof missing")}
    raw,_:=json.Marshal(map[string]any{"request_id":newID,"amount":"1.00","channel":"synthetic","account":"fixture","request_storage_version":2,"request_scope":scope})
    late:=httptest.NewRequest(http.MethodPost,"/affiliate/withdraw",bytes.NewReader(raw));late.Header.Set("Content-Type","application/json")
    w=httptest.NewRecorder();router.ServeHTTP(w,late);var lateResult envelope
    if err:=json.Unmarshal(w.Body.Bytes(),&lateResult);err!=nil||lateResult.StatusCode==0{t.Fatal("late request escaped fence")}
    if err:=db.Model(&models.AffiliateWithdrawRequest{}).Count(&count).Error;err!=nil||count!=1{t.Fatal("abandon created extra financial row")}
}
