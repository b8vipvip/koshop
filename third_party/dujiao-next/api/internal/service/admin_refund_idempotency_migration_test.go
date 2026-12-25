package service

import (
    "testing"
    "time"

    "github.com/dujiao-next/internal/models"
    "github.com/glebarez/sqlite"
    "github.com/shopspring/decimal"
    "gorm.io/gorm"
)

type legacyRefundRecordFixture struct{
    ID uint `gorm:"primarykey"`
    UserID uint `gorm:"index;not null;default:0"`
    GuestEmail string `gorm:"index;type:varchar(255)"`
    OrderID uint `gorm:"index;not null"`
    Type string `gorm:"index;type:varchar(32);not null"`
    Amount models.Money `gorm:"type:decimal(20,2);not null;default:0"`
    Currency string `gorm:"type:varchar(16);not null;default:''"`
    Remark string `gorm:"type:text"`
    CreatedAt time.Time `gorm:"index"`
    UpdatedAt time.Time `gorm:"index"`
    DeletedAt gorm.DeletedAt `gorm:"index"`
}
func(legacyRefundRecordFixture)TableName()string{return "order_refund_records"}
func TestAdminRefundIdentityMigrationPreservesLegacyRowsAndNullKeys(t *testing.T){
    db,err:=gorm.Open(sqlite.Open("file:refund-idem-migration?mode=memory&cache=shared"),&gorm.Config{})
    if err!=nil{t.Fatal(err)}
    if err:=db.AutoMigrate(&legacyRefundRecordFixture{});err!=nil{t.Fatal(err)}
    for i:=uint(1);i<=2;i++{if err:=db.Create(&legacyRefundRecordFixture{ID:i,OrderID:i,Type:"manual",Amount:models.NewMoneyFromDecimal(decimal.NewFromInt(int64(i))),Currency:"CNY",Remark:"fixture"}).Error;err!=nil{t.Fatal(err)}}
    if err:=db.AutoMigrate(&models.OrderRefundRecord{});err!=nil{t.Fatal(err)}
    if !db.Migrator().HasIndex(&models.OrderRefundRecord{},"idx_order_refund_request_key"){t.Fatal("request key uniqueness migration missing")}
    var old []models.OrderRefundRecord
    if err:=db.Order("id").Find(&old).Error;err!=nil||len(old)!=2{t.Fatal("legacy rows lost")}
    for i,r:=range old{if r.RequestKey!=nil||r.WalletTransactionID!=nil||r.Remark!="fixture"||!r.Amount.Decimal.Equal(decimal.NewFromInt(int64(i+1))){t.Fatal("legacy row changed")}}
    key:="fixture-unique-key"
    valid:=&models.OrderRefundRecord{OrderID:3,Type:"manual",Currency:"CNY",RequestKey:&key,RequestDigest:"fixture"}
    if err:=db.Create(valid).Error;err!=nil{t.Fatal(err)}
    duplicate:=&models.OrderRefundRecord{OrderID:4,Type:"manual",Currency:"CNY",RequestKey:&key,RequestDigest:"fixture"}
    if err:=db.Create(duplicate).Error;err==nil{t.Fatal("duplicate request key accepted")}
    if err:=db.Create(&models.OrderRefundRecord{OrderID:5,Type:"manual",Currency:"CNY"}).Error;err!=nil{t.Fatal("legacy optional key rejected")}
}
