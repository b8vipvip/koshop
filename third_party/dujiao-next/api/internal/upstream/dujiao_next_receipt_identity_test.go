package upstream

import (
    "context"
    "fmt"
    "net/http"
    "net/http/httptest"
    "testing"

    "github.com/dujiao-next/internal/models"
)

func TestUpstreamOrderAndProductReadsRequireExactReceiptIdentity(t *testing.T){
    for _,tc:=range []struct{name,body string;product,accept bool}{
        {"foreign-order",`{"ok":true,"order_id":12,"order_no":"foreign","status":"delivered","fulfillment":{"payload":"synthetic"}}`,false,false},
        {"missing-order",`{"ok":true,"status":"delivered"}`,false,false},
        {"order-false-envelope",`{"ok":false,"order_id":11,"status":"delivered"}`,false,false},
        {"order-exact",`{"ok":true,"order_id":11,"order_no":"expected","status":"delivered"}`,false,true},
        {"order-legacy",`{"order_id":11,"order_no":"expected","status":"delivered"}`,false,true},
        {"foreign-product",`{"ok":true,"product":{"id":12,"is_active":false}}`,true,false},
        {"missing-product",`{"ok":true,"product":{}}`,true,false},
        {"product-false-envelope",`{"ok":false,"product":{"id":11,"is_active":true}}`,true,false},
        {"product-exact",`{"ok":true,"product":{"id":11,"is_active":false}}`,true,true},
    }{
        t.Run(tc.name,func(t *testing.T){
            srv:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
                kind:="orders";if tc.product{kind="products"}
                if r.URL.Path!=fmt.Sprintf("/api/v1/upstream/%s/11",kind){t.Error("wrong target")}
                w.Header().Set("Content-Type","application/json");_,_=w.Write([]byte(tc.body))
            }));defer srv.Close()
            adapter:=NewDujiaoNextAdapter(&models.SiteConnection{BaseURL:srv.URL},t.TempDir())
            if tc.product{
                p,err:=adapter.GetProduct(context.Background(),11)
                if tc.accept!=(err==nil&&p!=nil&&p.ID==11){t.Fatalf("unexpected product receipt: %v",err)}
                if !tc.accept&&p!=nil{t.Fatal("foreign product exposed")}
            }else{
                o,err:=adapter.GetOrder(context.Background(),11)
                if tc.accept!=(err==nil&&o!=nil&&o.OrderID==11){t.Fatalf("unexpected order receipt: %v",err)}
                if !tc.accept&&o!=nil{t.Fatal("foreign order exposed")}
            }
        })
    }
}

func TestUpstreamCreationDoesNotAcceptSuccessWithoutRemoteReference(t *testing.T){
    for _,tc:=range []struct{body string;accept bool}{
        {`{"ok":true,"order_no":"remote"}`,false},
        {`{"ok":true,"order_id":11}`,false},
        {`{"ok":true,"order_id":11,"order_no":"remote"}`,true},
        {`{"ok":false,"error_code":"insufficient_balance"}`,true},
    }{
        srv:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
            w.Header().Set("Content-Type","application/json");_,_=w.Write([]byte(tc.body))
        }))
        a:=NewDujiaoNextAdapter(&models.SiteConnection{BaseURL:srv.URL},t.TempDir())
        p,err:=a.CreateOrder(context.Background(),CreateUpstreamOrderReq{SKUID:1,Quantity:1,DownstreamOrderNo:"fixture"})
        srv.Close()
        if tc.accept!=(err==nil&&p!=nil){t.Fatalf("unexpected creation receipt: %v",err)}
    }
}
