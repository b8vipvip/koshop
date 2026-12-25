package upstream

import(
    "context"
    "fmt"
    "net"
    "net/http"
    "net/netip"
    "net/url"
    "strings"
    "time"
)

// PublicCallbackTarget is shared by order input and actual callback delivery.
// A downstream-controlled destination is not an operator-approved origin;
// the signed fulfillment payload must not leave via HTTP/private network.
func PublicCallbackTarget(raw string)(*url.URL,error){
    target,err:=url.Parse(raw)
    if err!=nil||target==nil||target.Scheme!="https"||target.Hostname()==""||target.User!=nil||target.Fragment!=""||target.Opaque!=""||(target.Port()!=""&&target.Port()!="443"){
        return nil,fmt.Errorf("callback destination must be public HTTPS")
    }
    host:=strings.ToLower(strings.TrimSuffix(target.Hostname(),"."))
    if host==""||host=="localhost"||strings.HasSuffix(host,".localhost")||strings.Contains(host,"%"){
        return nil,fmt.Errorf("callback destination must be public HTTPS")
    }
    if addr,err:=netip.ParseAddr(host);err==nil&&!publicImageAddress(addr){
        return nil,fmt.Errorf("callback destination must be public HTTPS")
    }
    return target,nil
}

type publicResolver func(context.Context,string,string)([]netip.Addr,error)
type publicDialer func(context.Context,string,string)(net.Conn,error)

// All DNS answers must be public. Dial only the validated IP literal, never
// the hostname again, maintaining the original HTTP Host/TLS server name.
func resolveAndDialPublic(ctx context.Context,network,address string,lookup publicResolver,dial publicDialer)(net.Conn,error){
    host,port,err:=net.SplitHostPort(address)
    if err!=nil{return nil,fmt.Errorf("invalid public destination")}
    ips,err:=lookup(ctx,"ip",host)
    if err!=nil||len(ips)==0{return nil,fmt.Errorf("public destination resolution failed")}
    for _,ip:=range ips{
        if !publicImageAddress(ip){return nil,fmt.Errorf("destination is not public")}
    }
    for _,ip:=range ips{
        conn,err:=dial(ctx,network,net.JoinHostPort(ip.String(),port))
        if err==nil{return conn,nil}
    }
    return nil,fmt.Errorf("public destination connection failed")
}

func dialPublicDestination(ctx context.Context,network,address string)(net.Conn,error){
    dialer:=net.Dialer{Timeout:10*time.Second}
    return resolveAndDialPublic(ctx,network,address,net.DefaultResolver.LookupNetIP,dialer.DialContext)
}

// This client ignores environment proxies and never follows redirects.
// URL syntax is also checked separately immediately before signing/sending.
func NewPublicCallbackHTTPClient()*http.Client{
    return &http.Client{
        Timeout:15*time.Second,
        Transport:&http.Transport{DialContext:dialPublicDestination,TLSHandshakeTimeout:10*time.Second,ResponseHeaderTimeout:10*time.Second,IdleConnTimeout:15*time.Second,DisableKeepAlives:true},
        CheckRedirect:func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse},
    }
}
