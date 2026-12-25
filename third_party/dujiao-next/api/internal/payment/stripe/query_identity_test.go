package stripe

import(
    "context"
    "errors"
    "net/http"
    "net/http/httptest"
    "testing"
)
func TestQueryRejectsMismatchedStripeObjectIdentity(t *testing.T){
    server:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
        if r.Method!=http.MethodGet{t.Error("query is not read-only")}
        w.Header().Set("Content-Type","application/json")
        _,_=w.Write([]byte(`{"id":"different-synthetic-object","payment_status":"paid","status":"succeeded","currency":"usd","amount_total":1000,"amount_received":1000}`))
    }))
    defer server.Close()
    cfg:=&Config{APIBaseURL:server.URL,SecretKey:"synthetic-key"}
    if result,err:=queryCheckoutSession(context.Background(),cfg,"cs_fixture");result!=nil||!errors.Is(err,ErrResponseInvalid){t.Fatalf("mismatched session accepted: %v",err)}
    if result,err:=queryPaymentIntent(context.Background(),cfg,"pi_fixture");result!=nil||!errors.Is(err,ErrResponseInvalid){t.Fatalf("mismatched payment intent accepted: %v",err)}
}
