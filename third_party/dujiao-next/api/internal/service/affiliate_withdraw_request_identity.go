package service

import(
    "crypto/sha256"
    "encoding/hex"
    "encoding/json"
    "errors"
    "fmt"
    "strings"
    "github.com/dujiao-next/internal/models"
    "github.com/google/uuid"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

var ErrAffiliateWithdrawRequestInvalid=errors.New("affiliate withdraw request identity invalid")
var ErrAffiliateWithdrawRequestConflict=errors.New("affiliate withdraw request identity conflict")
type affiliateWithdrawIdentity struct{id,key,digest string}

// ValidateAffiliateWithdrawRequestID checks the canonical request identity
// without requiring an authenticated actor. Channel handlers call it before
// provisioning an OAuth-backed user so malformed intents have no side effects.
func ValidateAffiliateWithdrawRequestID(requestID string) error {
    normalized:=strings.ToLower(strings.TrimSpace(requestID))
    if normalized==""{return ErrAffiliateWithdrawRequestInvalid}
    id,err:=uuid.Parse(normalized)
    if err!=nil||id==uuid.Nil||id.String()!=normalized{return ErrAffiliateWithdrawRequestInvalid}
    return nil
}

func newAffiliateWithdrawIdentity(userID uint,requestID string,amount decimal.Decimal,channel,account string)(*affiliateWithdrawIdentity,error){
    normalized:=strings.ToLower(strings.TrimSpace(requestID))
    if normalized==""{return nil,nil}
    if userID==0||ValidateAffiliateWithdrawRequestID(normalized)!=nil{return nil,ErrAffiliateWithdrawRequestInvalid}
    key:=sha256.Sum256([]byte(fmt.Sprintf("affiliate-withdraw:%d:%s",userID,normalized)))
    raw,err:=json.Marshal(struct{User uint;Amount,Channel,Account string}{userID,amount.Round(2).StringFixed(2),strings.TrimSpace(channel),strings.TrimSpace(account)})
    if err!=nil{return nil,err}
    digest:=sha256.Sum256(raw)
    return &affiliateWithdrawIdentity{id:normalized,key:hex.EncodeToString(key[:]),digest:hex.EncodeToString(digest[:])},nil
}
func lookupAffiliateWithdrawReplay(tx *gorm.DB,meta *affiliateWithdrawIdentity,profileID uint)(*models.AffiliateWithdrawRequest,error){
    if meta==nil{return nil,nil}
    var row models.AffiliateWithdrawRequest
    r:=tx.Unscoped().Where("request_key = ?",meta.key).Limit(1).Find(&row)
    if r.Error!=nil{return nil,r.Error}
    if r.RowsAffected==0{return nil,nil}
    if row.ID==0||row.DeletedAt.Valid||row.AffiliateProfileID!=profileID||row.RequestDigest!=meta.digest{return nil,ErrAffiliateWithdrawRequestConflict}
    return &row,nil
}


// Scope from the authenticated dashboard is an opaque local persistence
// namespace, not a credential. The server still authorizes every request.
func affiliateWithdrawScope(userID uint)string{
    // Match the server request-key actor namespace even if an affiliate
    // profile is replaced. Never hide the same user's unresolved intent.
    sum:=sha256.Sum256([]byte(fmt.Sprintf("affiliate-withdraw-scope-v2:%d",userID)))
    return hex.EncodeToString(sum[:])
}
// AffiliateWithdrawScopeMatches binds a submitted UI intent to the
// authenticated actor without trusting the client scope as a credential.
func AffiliateWithdrawScopeMatches(userID uint,scope string)bool{
    return userID!=0&&scope==affiliateWithdrawScope(userID)
}
type AffiliateWithdrawReceipt struct{
    ID uint `json:"id"`
    RequestID string `json:"request_id"`
    Status string `json:"status"`
    Abandoned bool `json:"abandoned,omitempty"`
}

// Receipt-only lookup is intentionally read-only. Null is not evidence of
// failure, because a prior request could still arrive at the server.
func(s *AffiliateService)GetAffiliateWithdrawReceipt(userID uint,requestID string)(*AffiliateWithdrawReceipt,error){
    if s==nil||s.repo==nil{return nil,ErrNotFound}
    meta,err:=newAffiliateWithdrawIdentity(userID,requestID,decimal.Zero,"","")
    if err!=nil{return nil,err}
    if meta==nil{return nil,ErrAffiliateWithdrawRequestInvalid}
    var receipt *AffiliateWithdrawReceipt
    err=s.repo.Transaction(func(tx *gorm.DB)error{
        profile,err:=s.repo.WithTx(tx).GetProfileByUserID(userID)
        if err!=nil{return err}
        if profile==nil{return nil}
        var row models.AffiliateWithdrawRequest
        found:=tx.Unscoped().Where("request_key = ? AND affiliate_profile_id = ?",meta.key,profile.ID).Limit(1).Find(&row)
        if found.Error!=nil{return found.Error}
        if found.RowsAffected==0{return nil}
        if isAffiliateWithdrawAbandonFence(&row){if err:=validateAffiliateWithdrawAbandonFence(tx,row.ID);err!=nil{return err};receipt=affiliateWithdrawAbandonReceipt(meta);return nil}
        // A row occupying this exact request key but failing both the
        // legitimate-withdrawal and exact-fence shapes is corruption, not an
        // unknown request. Never report it as an empty receipt.
        _,digestErr:=hex.DecodeString(row.RequestDigest)
        if row.DeletedAt.Valid||row.ID==0||!row.Amount.Decimal.IsPositive()||len(row.RequestDigest)!=64||digestErr!=nil{return ErrAffiliateWithdrawRequestConflict}
        receipt=&AffiliateWithdrawReceipt{ID:row.ID,RequestID:meta.id,Status:row.Status}
        return nil
    })
    return receipt,err
}
