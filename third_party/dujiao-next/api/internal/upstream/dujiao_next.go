package upstream

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	_ "golang.org/x/image/webp"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/dujiao-next/internal/logger"
	"github.com/dujiao-next/internal/models"

	"github.com/google/uuid"
)

// upstreamHTTPError 上游返回非 200 时的结构化错误
type upstreamHTTPError struct {
    Status int
    Code string
}

func (e *upstreamHTTPError) Error() string {
    if e.Code!="" { return fmt.Sprintf("upstream responded with status %d (%s)",e.Status,e.Code) }
    return fmt.Sprintf("upstream responded with status %d",e.Status)
}

const maxUpstreamJSONBytes int64=32<<20
const maxUpstreamImageBytes int64=16<<20
const maxUpstreamImagePixels int64=16_000_000

func readBoundedUpstreamBody(resp *http.Response,limit int64)([]byte,error){
    if resp.ContentLength>limit{return nil,fmt.Errorf("upstream response exceeds size limit")}
    raw,err:=io.ReadAll(io.LimitReader(resp.Body,limit+1))
    if err!=nil{return nil,fmt.Errorf("upstream response read failed")}
    if int64(len(raw))>limit{return nil,fmt.Errorf("upstream response exceeds size limit")}
    return raw,nil
}

// No signed request follows a redirect; never forward custom credential
// headers or silently change the original signed method/destination.
func noUpstreamRedirect(_ *http.Request,_ []*http.Request)error{return http.ErrUseLastResponse}
func recognizedUpstreamCode(code string)string{
    switch code{case "product_deleted","product_not_found","product_unavailable":return code}
    return ""
}

// extractUpstreamErrorCode 从错误链中提取 upstreamHTTPError.Code
func extractUpstreamErrorCode(err error) string {
	var ue *upstreamHTTPError
	if errors.As(err, &ue) {
		return ue.Code
	}
	return ""
}

// DujiaoNextAdapter Dujiao-Next 协议适配器
type DujiaoNextAdapter struct {
	baseURL    string
	apiKey     string
	apiSecret  string
	uploadsDir string
	client     *http.Client
}

// NewDujiaoNextAdapter 创建 Dujiao-Next 适配器
func NewDujiaoNextAdapter(conn *models.SiteConnection, uploadsDir string) *DujiaoNextAdapter {
	return &DujiaoNextAdapter{
		baseURL:    strings.TrimRight(conn.BaseURL, "/"),
		apiKey:     conn.ApiKey,
		apiSecret:  conn.ApiSecret,
		uploadsDir: uploadsDir,
		client: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

// Ping 连接测试
func (a *DujiaoNextAdapter) Ping(ctx context.Context) (*PingResult, error) {
	var result struct {
		OK bool `json:"ok"`
		PingResult
	}
	if err := a.doRequest(ctx, http.MethodPost, "/api/v1/upstream/ping", nil, &result); err != nil {
		return nil, err
	}
	if !result.OK {
		return nil, fmt.Errorf("ping failed")
	}
	return &result.PingResult, nil
}

// ListCategories 拉取上游分类列表
func (a *DujiaoNextAdapter) ListCategories(ctx context.Context) (*CategoryListResult, error) {
	var result struct {
		OK         bool               `json:"ok"`
		Categories []UpstreamCategory `json:"categories"`
	}
	if err := a.doRequest(ctx, http.MethodGet, "/api/v1/upstream/categories", nil, &result); err != nil {
		// 旧版上游不支持分类 API，返回空列表
		var ue *upstreamHTTPError
		if errors.As(err, &ue) && ue.Status == http.StatusNotFound {
			return &CategoryListResult{Supported: false, Categories: []UpstreamCategory{}}, nil
		}
		return nil, err
	}
	return &CategoryListResult{Supported: true, Categories: result.Categories}, nil
}

// ListProducts 拉取上游商品列表
func (a *DujiaoNextAdapter) ListProducts(ctx context.Context, opts ListProductsOpts) (*ProductListResult, error) {
    query:=url.Values{"page":{strconv.Itoa(opts.Page)},"page_size":{strconv.Itoa(opts.PageSize)}}
    if opts.UpdatedAfter!=nil{query.Set("updated_after",opts.UpdatedAfter.Format(time.RFC3339))}
    if opts.IncludeInactive{query.Set("include_inactive","true")}
    path:="/api/v1/upstream/products?"+query.Encode()
	var result ProductListResult
	if err := a.doRequest(ctx, http.MethodGet, path, nil, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// GetProduct 获取单个商品详情
// 上游已删除（软删）→ 返回 ErrUpstreamProductDeleted
// 旧版上游对下架商品也返回 404 product_unavailable → 返回 ErrUpstreamProductUnavailable
// 新版上游下架商品改为 200 + is_active=false，调用方应根据 IsActive 字段判断
func (a *DujiaoNextAdapter) GetProduct(ctx context.Context, productID uint) (*UpstreamProduct, error) {
    if productID==0{return nil,fmt.Errorf("invalid upstream product reference")}
	path := fmt.Sprintf("/api/v1/upstream/products/%d", productID)
	var result struct {
		OK      *bool           `json:"ok"`
		Product UpstreamProduct `json:"product"`
	}
	if err := a.doRequest(ctx, http.MethodGet, path, nil, &result); err != nil {
		// 解析上游返回的 error_code 归一化为哨兵错误
		switch extractUpstreamErrorCode(err) {
		case "product_deleted", "product_not_found":
			return nil, ErrUpstreamProductDeleted
		case "product_unavailable":
			return nil, ErrUpstreamProductUnavailable
		}
		return nil, err
	}
    if (result.OK!=nil&&!*result.OK)||result.Product.ID!=productID{
        return nil,fmt.Errorf("upstream product receipt identity mismatch")
    }
	return &result.Product, nil
}

// CreateOrder 发起采购单
func (a *DujiaoNextAdapter) CreateOrder(ctx context.Context, req CreateUpstreamOrderReq) (*CreateUpstreamOrderResp, error) {
	var result CreateUpstreamOrderResp
	if err := a.doRequest(ctx, http.MethodPost, "/api/v1/upstream/orders", req, &result); err != nil {
		return nil, err
	}
    if result.OK&&(result.OrderID==0||strings.TrimSpace(result.OrderNo)==""){
        // Success without a usable reference is uncertain, not an accepted
        // order. Caller retries using the original downstream reference.
        return nil,fmt.Errorf("upstream creation receipt missing order reference")
    }
	return &result, nil
}

// GetOrder 查询上游订单状态
func (a *DujiaoNextAdapter) GetOrder(ctx context.Context, orderID uint) (*UpstreamOrderDetail, error) {
    if orderID==0{return nil,fmt.Errorf("invalid upstream order reference")}
	path := fmt.Sprintf("/api/v1/upstream/orders/%d", orderID)
    var result struct{
        OK *bool `json:"ok"`
        UpstreamOrderDetail
    }
	if err := a.doRequest(ctx, http.MethodGet, path, nil, &result); err != nil {
		return nil, err
	}
    if (result.OK!=nil&&!*result.OK)||result.OrderID!=orderID{
        return nil,fmt.Errorf("upstream order receipt identity mismatch")
    }
	return &result.UpstreamOrderDetail, nil
}

// CancelOrder 取消采购单
func (a *DujiaoNextAdapter) CancelOrder(ctx context.Context, orderID uint) error {
	path := fmt.Sprintf("/api/v1/upstream/orders/%d/cancel", orderID)
	var result struct {
		OK bool `json:"ok"`
	}
	if err := a.doRequest(ctx, http.MethodPost, path, nil, &result); err != nil {
		return err
	}
	if !result.OK {
		return fmt.Errorf("cancel order failed")
	}
	return nil
}

// DownloadImage 下载图片到本地
// External image hosts are not authorized to resolve to local/private
// networks. Resolve once and dial the validated address, retaining the URL
// hostname for the HTTP Host and TLS certificate verification.
func publicImageAddress(ip netip.Addr)bool{
    ip=ip.Unmap()
    if !ip.IsGlobalUnicast()||ip.IsPrivate()||ip.IsLoopback()||ip.IsLinkLocalUnicast(){return false}
    if ip.Is6()&&!netip.MustParsePrefix("2000::/3").Contains(ip){return false}
    for _,raw:=range []string{"0.0.0.0/8","100.64.0.0/10","192.0.0.0/24","192.0.2.0/24","192.88.99.0/24","198.18.0.0/15","198.51.100.0/24","203.0.113.0/24","240.0.0.0/4","2001:db8::/32","64:ff9b::/96","64:ff9b:1::/48","2001::/32","2002::/16"}{
        if netip.MustParsePrefix(raw).Contains(ip){return false}
    }
    return true
}
func dialPublicImage(ctx context.Context,network,address string)(net.Conn,error){
    return dialPublicDestination(ctx,network,address)
}

func (a *DujiaoNextAdapter) DownloadImage(ctx context.Context,imageURL string)(string,error){
    base,err:=url.Parse(a.baseURL)
    if err!=nil||base.Host==""||base.User!=nil||(base.Scheme!="http"&&base.Scheme!="https"){return "",fmt.Errorf("invalid upstream image base")}
    ref,err:=url.Parse(imageURL)
    if err!=nil||ref.User!=nil{return "",fmt.Errorf("invalid image URL")}
    target:=base.ResolveReference(ref)
    if target.Host==""||target.User!=nil||(target.Scheme!="http"&&target.Scheme!="https"){return "",fmt.Errorf("invalid image destination")}
    client:=*a.client
    client.CheckRedirect=noUpstreamRedirect
    sameOrigin:=strings.EqualFold(target.Scheme,base.Scheme)&&strings.EqualFold(target.Host,base.Host)
    if !sameOrigin{
        // Explicit admin-configured origin may be private. Untrusted image
        // metadata may use public HTTPS only, with DNS/IP validation and
        // without environment proxies or redirects.
        if target.Scheme!="https"||(target.Port()!=""&&target.Port()!="443"){return "",fmt.Errorf("external image must use public HTTPS")}
        transport:=&http.Transport{DialContext:dialPublicImage,TLSHandshakeTimeout:10*time.Second,ResponseHeaderTimeout:15*time.Second,IdleConnTimeout:15*time.Second}
        defer transport.CloseIdleConnections()
        client.Transport=transport
    }
    req,err:=http.NewRequestWithContext(ctx,http.MethodGet,target.String(),nil)
    if err!=nil{return "",fmt.Errorf("create image request failed")}
    resp,err:=client.Do(req)
    if err!=nil{return "",fmt.Errorf("download image failed")}
    defer resp.Body.Close()
    if resp.StatusCode!=http.StatusOK{return "",fmt.Errorf("download image: status %d",resp.StatusCode)}
    raw,err:=readBoundedUpstreamBody(resp,maxUpstreamImageBytes);if err!=nil{return "",err}
    cfg,kind,err:=image.DecodeConfig(bytes.NewReader(raw))
    if err!=nil||cfg.Width<=0||cfg.Height<=0||int64(cfg.Width)>maxUpstreamImagePixels/int64(cfg.Height){return "",fmt.Errorf("invalid or oversized raster image")}
    var ext string
    switch kind{case "jpeg":ext=".jpg";case "png":ext=".png";case "gif":ext=".gif";case "webp":ext=".webp";default:return "",fmt.Errorf("unsupported raster image")}
    if _,decoded,err:=image.Decode(bytes.NewReader(raw));err!=nil||decoded!=kind{return "",fmt.Errorf("incomplete raster image")}
    filename:=uuid.New().String()+ext
    dir:=filepath.Join(a.uploadsDir,"upstream")
    if err:=os.MkdirAll(dir,0755);err!=nil{return "",fmt.Errorf("create uploads dir failed")}
    f,err:=os.CreateTemp(dir,".image-*");if err!=nil{return "",fmt.Errorf("create temporary image failed")}
    temp:=f.Name()
    defer os.Remove(temp)
    if _,err:=f.Write(raw);err!=nil{_ = f.Close();return "",fmt.Errorf("write image failed")}
    if err:=f.Chmod(0644);err!=nil{_ = f.Close();return "",fmt.Errorf("set image permissions failed")}
    if err:=f.Sync();err!=nil{_ = f.Close();return "",fmt.Errorf("sync image failed")}
    if err:=f.Close();err!=nil{return "",fmt.Errorf("close image failed")}
    if err:=os.Rename(temp,filepath.Join(dir,filename));err!=nil{return "",fmt.Errorf("publish image failed")}
    return "/uploads/upstream/"+filename,nil
}

// doRequest 发送签名请求
func (a *DujiaoNextAdapter) doRequest(ctx context.Context, method, path string, body interface{}, result interface{}) error {
	var bodyBytes []byte
	if body != nil {
		var err error
		bodyBytes, err = json.Marshal(body)
		if err != nil {
			return fmt.Errorf("marshal request body: %w", err)
		}
	}

	// 签名用的 path 不含 query string
	signPath := path
	if idx := strings.Index(path, "?"); idx > 0 {
		signPath = path[:idx]
	}

	timestamp := time.Now().Unix()
	signature := Sign(a.apiSecret, method, signPath, timestamp, bodyBytes)

	url := a.baseURL + path
	var bodyReader io.Reader
	if bodyBytes != nil {
		bodyReader = bytes.NewReader(bodyBytes)
	}

	req, err := http.NewRequestWithContext(ctx, method, url, bodyReader)
	if err != nil {
		return fmt.Errorf("create request: %w", err)
	}

	req.Header.Set(HeaderApiKey, a.apiKey)
	req.Header.Set(HeaderTimestamp, fmt.Sprintf("%d", timestamp))
	req.Header.Set(HeaderSignature, signature)
	if bodyBytes != nil {
		req.Header.Set("Content-Type", "application/json")
	}

    client:=*a.client
    client.CheckRedirect=noUpstreamRedirect
	resp, err := client.Do(req)
	if err != nil {
        if ctx.Err()!=nil{return ctx.Err()}
		return fmt.Errorf("send upstream request failed")
	}
	defer resp.Body.Close()

	respBody, err := readBoundedUpstreamBody(resp,maxUpstreamJSONBytes)
	if err != nil { return err }

	if resp.StatusCode != http.StatusOK {
		logger.Warnw("upstream_request_error","method",method,"status",resp.StatusCode)
		var errPayload struct {
			ErrorCode string `json:"error_code"`
		}
		_ = json.Unmarshal(respBody, &errPayload)
		return &upstreamHTTPError{Status:resp.StatusCode,Code:recognizedUpstreamCode(errPayload.ErrorCode)}
	}

	if result != nil {
		if err := json.Unmarshal(respBody, result); err != nil {
			return fmt.Errorf("invalid upstream response")
		}
	}

	return nil
}
