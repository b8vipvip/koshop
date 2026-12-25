package repository
import(
    "testing"
    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
)
func TestAdminPaymentHoldFilterPreservesLightweightExportEvidence(t *testing.T){
    repo,db:=setupPaymentRepositoryTest(t)
    for _,p:=range []*models.Payment{
        {OrderID:1,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",Status:constants.PaymentStatusPending,Currency:"CNY"},
        {OrderID:2,ChannelID:1,ProviderType:"synthetic",ChannelType:"synthetic",Status:constants.PaymentStatusExpired,Currency:"CNY",ReconciliationRequired:true,ReconciliationReason:"order_funding_mismatch"},
    }{if err:=db.Create(p).Error;err!=nil{t.Fatal(err)}}
    held:=true
    rows,total,err:=repo.ListAdmin(PaymentListFilter{Page:1,PageSize:20,ReconciliationRequired:&held,Lightweight:true})
    if err!=nil||total!=1||len(rows)!=1||rows[0].OrderID!=2||!rows[0].ReconciliationRequired||rows[0].ReconciliationReason!="order_funding_mismatch"{t.Fatalf("hold/export evidence missing: rows=%d count=%d err=%v",len(rows),total,err)}
    held=false
    rows,total,err=repo.ListAdmin(PaymentListFilter{Page:1,PageSize:20,ReconciliationRequired:&held})
    if err!=nil||total!=1||len(rows)!=1||rows[0].OrderID!=1{t.Fatalf("normal filter incorrect: rows=%d total=%d err=%v",len(rows),total,err)}
}
