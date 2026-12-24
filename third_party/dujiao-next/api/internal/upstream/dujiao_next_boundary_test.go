package upstream

import (
    "bytes"
    "context"
    "image"
    "image/png"
    "net/http"
    "net/http/httptest"
    "net/netip"
    "os"
    "path/filepath"
    "strings"
    "testing"
    "time"

    "github.com/dujiao-next/internal/models"
)

func TestSignedUpstreamRequestDoesNotFollowRedirectOrLeakRemoteBody(t *testing.T){
    forwarded:=0
    target:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){forwarded++;w.WriteHeader(200)}))
    defer target.Close()
    origin:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
        if r.Header.Get(HeaderApiKey)!="synthetic-key"{t.Error("signature header absent at intended origin")}
        w.Header().Set("Location",target.URL)
        w.WriteHeader(http.StatusTemporaryRedirect)
        _,_=w.Write([]byte("fixture-private-origin-body"))
    }))
    defer origin.Close()
    adapter:=NewDujiaoNextAdapter(&models.SiteConnection{BaseURL:origin.URL,ApiKey:"synthetic-key",ApiSecret:"synthetic-secret"},t.TempDir())
    err:=adapter.doRequest(context.Background(),http.MethodGet,"/fixture?x=fixture",nil,nil)
    if err==nil||forwarded!=0||strings.Contains(err.Error(),"fixture-private"){t.Fatalf("redirect not rejected or error not redacted: forwarded=%d",forwarded)}
}
func TestUpstreamProductErrorKeepsOnlyKnownCodeAndBoundsResponse(t *testing.T){
    origin:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
        if r.URL.Path=="/api/v1/upstream/products/1"{
            w.WriteHeader(404);_,_=w.Write([]byte(`{"error_code":"product_deleted","error_message":"synthetic-private-message"}`));return
        }
        w.Header().Set("Content-Length","999999999");w.WriteHeader(200)
    }))
    defer origin.Close()
    adapter:=NewDujiaoNextAdapter(&models.SiteConnection{BaseURL:origin.URL},t.TempDir())
    if _,err:=adapter.GetProduct(context.Background(),1);err!=ErrUpstreamProductDeleted{t.Fatal("known product status lost")}
    if err:=adapter.doRequest(context.Background(),http.MethodGet,"/fixture",nil,nil);err==nil{t.Fatal("oversized response accepted")}
}
func TestUpstreamImageValidatesRasterAndPublishesOnlyCompleteFile(t *testing.T){
    var imageBytes bytes.Buffer
    if err:=png.Encode(&imageBytes,image.NewRGBA(image.Rect(0,0,2,2)));err!=nil{t.Fatal(err)}
    origin:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
        if r.URL.Path=="/good.html"{_,_=w.Write(imageBytes.Bytes());return}
        if r.URL.Path=="/truncated.png"{_,_=w.Write(imageBytes.Bytes()[:24]);return}
        w.Header().Set("Content-Type","image/png");_,_=w.Write([]byte("<html>fixture</html>"))
    }))
    defer origin.Close()
    uploads:=t.TempDir()
    adapter:=NewDujiaoNextAdapter(&models.SiteConnection{BaseURL:origin.URL},uploads)
    for _,path:=range []string{"/bad.png","/truncated.png"}{
        if _,err:=adapter.DownloadImage(context.Background(),path);err==nil{t.Fatal("invalid image published")}
    }
    path,err:=adapter.DownloadImage(context.Background(),"/good.html");if err!=nil||!strings.HasSuffix(path,".png"){t.Fatal("actual raster type not used")}
    files,err:=os.ReadDir(filepath.Join(uploads,"upstream"));if err!=nil||len(files)!=1||strings.HasPrefix(files[0].Name(),".image-"){t.Fatal("partial image left behind")}
}
func TestExternalImageAddressPolicyAndOffsetEncoding(t *testing.T){
    for _,raw:=range []string{"127.0.0.1","10.0.0.1","169.254.169.254","100.64.0.1","::1","::ffff:127.0.0.1","fc00::1","64:ff9b::7f00:1","2001:db8::1"}{if publicImageAddress(netip.MustParseAddr(raw)){t.Fatalf("non-public address accepted: %s",raw)}}
    zone:=time.FixedZone("fixture",8*3600)
    expected:=time.Date(2026,1,2,3,4,5,0,zone)
    origin:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
        if r.URL.Query().Get("updated_after")!=expected.Format(time.RFC3339){t.Error("timezone offset was not URL encoded")}
        _,_=w.Write([]byte(`{"total":0,"items":[]}`))
    }))
    defer origin.Close()
    adapter:=NewDujiaoNextAdapter(&models.SiteConnection{BaseURL:origin.URL},t.TempDir())
    if _,err:=adapter.ListProducts(context.Background(),ListProductsOpts{Page:1,PageSize:10,UpdatedAfter:&expected});err!=nil{t.Fatal(err)}
}
