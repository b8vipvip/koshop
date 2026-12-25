package wechatpay

import(
    "errors"
    "testing"
)
func TestQueryResultRejectsMissingOrDifferentMerchantOrder(t *testing.T){
    for _,raw:=range []map[string]interface{}{
        {"trade_state":"SUCCESS"},
        {"trade_state":"SUCCESS","out_trade_no":"different-synthetic-order"},
    }{
        if result,err:=parseQueryResult(raw,"expected-synthetic-order");result!=nil||!errors.Is(err,ErrResponseInvalid){t.Fatalf("wrong identity accepted: %v",err)}
    }
    if result,err:=parseQueryResult(map[string]interface{}{"trade_state":"NOTPAY","out_trade_no":"expected-synthetic-order"},"expected-synthetic-order");err!=nil||result==nil||result.OrderNo!="expected-synthetic-order"{t.Fatalf("matching identity rejected: %v",err)}
}
