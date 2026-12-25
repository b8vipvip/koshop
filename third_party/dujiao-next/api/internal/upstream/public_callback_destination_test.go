package upstream

import(
    "context"
    "net"
    "net/http"
    "net/netip"
    "testing"
)
func TestPublicCallbackRejectsNonHTTPSAndPrivateDestination(t *testing.T){
    for _,raw:=range []string{"http://example.invalid/callback","https://127.0.0.1/callback","https://[::1]/callback","https://localhost./callback","https://user@example.invalid/callback","https://example.invalid:8443/callback","https://example.invalid/path#fragment"}{
        if target,err:=PublicCallbackTarget(raw);target!=nil||err==nil{t.Fatalf("unsafe callback accepted: %s",raw)}
    }
    for _,raw:=range []string{"https://example.invalid/callback","https://example.invalid:443/callback?event=1"}{
        if target,err:=PublicCallbackTarget(raw);err!=nil||target==nil{t.Fatalf("valid public HTTPS syntax rejected: %v",err)}
    }
    client:=NewPublicCallbackHTTPClient()
    transport,ok:=client.Transport.(*http.Transport)
    if !ok||transport.Proxy!=nil||transport.DialContext==nil||client.CheckRedirect(nil,nil)!=http.ErrUseLastResponse{t.Fatal("callback transport is not pinned/no-proxy/no-redirect")}
}
func TestPublicDNSAnswersAreValidatedBeforeDialAndPinned(t *testing.T){
    calls:=0
    dial:=func(_ context.Context,_ string,address string)(net.Conn,error){
        calls++
        if address!="8.8.8.8:443"{t.Errorf("did not dial exact resolved public literal: %s",address)}
        a,b:=net.Pipe();_ = b.Close();return a,nil
    }
    lookup:=func(_ context.Context,network,host string)([]netip.Addr,error){
        if network!="ip"||host!="example.invalid"{t.Error("incorrect resolution target")}
        return []netip.Addr{netip.MustParseAddr("8.8.8.8"),netip.MustParseAddr("127.0.0.1")},nil
    }
    if conn,err:=resolveAndDialPublic(context.Background(),"tcp","example.invalid:443",lookup,dial);conn!=nil||err==nil||calls!=0{t.Fatal("mixed DNS answer reached dial")}
    lookup=func(context.Context,string,string)([]netip.Addr,error){return []netip.Addr{netip.MustParseAddr("8.8.8.8")},nil}
    conn,err:=resolveAndDialPublic(context.Background(),"tcp","example.invalid:443",lookup,dial)
    if err!=nil||conn==nil||calls!=1{t.Fatalf("public IP pin rejected: %v",err)}
    _=conn.Close()
}
