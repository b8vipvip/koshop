package paypal

import(
    "context"
    "errors"
    "net/http"
    "net/http/httptest"
    "testing"
)
func TestCaptureRejectsMismatchedSyntheticOrderIdentity(t *testing.T){
    server:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
        w.Header().Set("Content-Type","application/json")
        switch r.URL.Path{
        case "/v1/oauth2/token": _,_=w.Write([]byte(`{"access_token":"synthetic-test-token","token_type":"Bearer"}`))
        case "/v2/checkout/orders/fixture-order/capture":
            if r.Method!=http.MethodPost{t.Error("unexpected mock capture method")}
            _,_=w.Write([]byte(`{"id":"different-synthetic-order","status":"COMPLETED"}`))
        default: t.Errorf("unexpected mock path: %s",r.URL.Path);w.WriteHeader(http.StatusNotFound)
        }
    }))
    defer server.Close()
    cfg:=&Config{BaseURL:server.URL,ClientID:"synthetic-id",ClientSecret:"synthetic-secret",ReturnURL:"https://example.invalid/return",CancelURL:"https://example.invalid/cancel"}
    if result,err:=CaptureOrder(context.Background(),cfg,"fixture-order");result!=nil||!errors.Is(err,ErrResponseInvalid){t.Fatalf("mismatched mock capture accepted: %v",err)}
}
