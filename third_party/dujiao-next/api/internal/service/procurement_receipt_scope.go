package service

import (
    "errors"

    "github.com/dujiao-next/internal/constants"
    "github.com/dujiao-next/internal/models"
    "github.com/dujiao-next/internal/upstream"
    "gorm.io/gorm"
    "gorm.io/gorm/clause"
    gormlogger "gorm.io/gorm/logger"
)

var ErrProcurementCallbackAuthority=errors.New("procurement receipt authority changed")

type procurementReceiptScope struct{
    procurement models.ProcurementOrder
    connection models.SiteConnection
    requireActive bool
}
func newProcurementReceiptScope(before *models.ProcurementOrder,conn *models.SiteConnection,requireActive bool)*procurementReceiptScope{
    if before==nil||conn==nil||before.ID==0||before.ConnectionID==0||before.ConnectionID!=conn.ID||
        before.LocalOrderID==0||before.LocalOrderNo==""||(before.UpstreamOrderID==0&&before.UpstreamOrderNo=="")||
        conn.ApiKey==""||conn.ApiSecret==""||(requireActive&&conn.Status!=constants.ConnectionStatusActive){
        return nil
    }
    if conn.Status!=constants.ConnectionStatusActive&&conn.Status!=constants.ConnectionStatusPending{return nil}
    return &procurementReceiptScope{
        procurement:models.ProcurementOrder{ID:before.ID,ConnectionID:before.ConnectionID,LocalOrderID:before.LocalOrderID,LocalOrderNo:before.LocalOrderNo,UpstreamOrderID:before.UpstreamOrderID,UpstreamOrderNo:before.UpstreamOrderNo},
        connection:models.SiteConnection{ID:conn.ID,ApiKey:conn.ApiKey,ApiSecret:conn.ApiSecret,BaseURL:conn.BaseURL,Protocol:conn.Protocol,Status:conn.Status},
        requireActive:requireActive,
    }
}
func matchesProcurementOrderDetail(before *models.ProcurementOrder,detail *upstream.UpstreamOrderDetail)bool{
    return before!=nil&&detail!=nil&&before.UpstreamOrderID!=0&&detail.OrderID==before.UpstreamOrderID&&
        (before.UpstreamOrderNo==""||detail.OrderNo==before.UpstreamOrderNo)
}
func guardProcurementReceiptTx(tx *gorm.DB,scope *procurementReceiptScope,current *models.ProcurementOrder)error{
    if tx==nil||scope==nil||current==nil{return ErrProcurementCallbackAuthority}
    old:=scope.procurement
    if current.ID!=old.ID||current.ConnectionID!=old.ConnectionID||current.LocalOrderID!=old.LocalOrderID||
        current.LocalOrderNo!=old.LocalOrderNo||current.UpstreamOrderID!=old.UpstreamOrderID||current.UpstreamOrderNo!=old.UpstreamOrderNo{return ErrProcurementCallbackAuthority}
    conn:=scope.connection
    if scope.requireActive&&conn.Status!=constants.ConnectionStatusActive{return ErrProcurementCallbackAuthority}
    // The procurement row is already locked. Bind exact current connection
    // and credentials in the same transaction; do not interpolate secrets
    // into SQL diagnostics, including failed authorization queries.
    var row models.SiteConnection
    err:=tx.Session(&gorm.Session{Logger:gormlogger.Default.LogMode(gormlogger.Silent)}).Clauses(clause.Locking{Strength:"UPDATE"}).
        Select("id").Where("id = ? AND api_key = ? AND api_secret = ? AND base_url = ? AND protocol = ? AND status = ?",
        conn.ID,conn.ApiKey,conn.ApiSecret,conn.BaseURL,conn.Protocol,conn.Status).Take(&row).Error
    if errors.Is(err,gorm.ErrRecordNotFound){return ErrProcurementCallbackAuthority}
    return err
}
