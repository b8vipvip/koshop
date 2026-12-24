package channel

import (
    "net/http"
    "net/http/httptest"
    "testing"

    "github.com/gin-gonic/gin"
)

func TestChannelIdentityAliasesRejectContradictoryAccounts(t *testing.T){
    cases:=[]struct{primary,legacy,want string}{
        {"fixture-a","fixture-b",""},
        {" fixture-a ","fixture-a","fixture-a"},
        {"","fixture-b","fixture-b"},
        {"fixture-a","","fixture-a"},
    }
    for _,tc:=range cases{if got:=channelUserIDValue(tc.primary,tc.legacy);got!=tc.want{t.Fatalf("alias mismatch got=%q want=%q",got,tc.want)}}
    for _,query:=range []string{"channel_user_id=fixture-a&telegram_user_id=fixture-b","channel_user_id=fixture-a&channel_user_id=fixture-b","telegram_user_id=fixture-a&telegram_user_id=fixture-b"}{
        c,_:=gin.CreateTestContext(httptest.NewRecorder())
        c.Request=httptest.NewRequest(http.MethodGet,"/?"+query,nil)
        if id,ok:=channelUserIDQuery(c);id!=""||ok{t.Fatal("ambiguous query identity accepted")}
    }
}

func TestChannelScopedReadsRejectAmbiguousIdentityBeforeAccess(t *testing.T){
    h:=&Handler{}
    cases:=[]struct{name,path string;handler gin.HandlerFunc}{
        {"payment no identity","/payment-channels?order_no=fixture",h.GetPaymentChannels},
        {"payment contradictory","/payment-channels?order_no=fixture&channel_user_id=a&telegram_user_id=b",h.GetPaymentChannels},
        {"payment incompatible context","/payment-channels?order_no=fixture&context=recharge&channel_user_id=a",h.GetPaymentChannels},
        {"catalog contradictory","/products?channel_user_id=a&telegram_user_id=b",h.GetProducts},
        {"product contradictory","/products/12?channel_user_id=a&telegram_user_id=b",h.GetProductDetail},
    }
    for _,tc:=range cases{
        t.Run(tc.name,func(t *testing.T){
            recorder:=httptest.NewRecorder();c,_:=gin.CreateTestContext(recorder)
            c.Request=httptest.NewRequest(http.MethodGet,tc.path,nil)
            tc.handler(c)
            if recorder.Code!=http.StatusBadRequest{t.Fatalf("status=%d",recorder.Code)}
        })
    }
}
