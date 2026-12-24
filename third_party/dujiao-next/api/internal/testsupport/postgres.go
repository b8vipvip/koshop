// Package testsupport provides guarded synthetic integration fixtures.
package testsupport

import(
    "crypto/rand"
    "encoding/hex"
    "net/url"
    "os"
    "testing"

    "gorm.io/driver/postgres"
    "gorm.io/gorm"
    "gorm.io/gorm/logger"
)

// Only the CI-only synthetic loopback database is accepted. Never pass a
// production DSN. A unique schema is created and only that schema is dropped.
func OpenIsolatedPostgres(t *testing.T, entities ...interface{}) *gorm.DB {
    t.Helper()
    raw := os.Getenv("KOSHOP_TEST_POSTGRES_DSN")
    if raw == "" { t.Skip("dedicated ephemeral PostgreSQL is not configured") }
    u, err := url.Parse(raw)
    if err != nil || u.Scheme != "postgres" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User == nil || u.User.Username() != "koshop_ci" || u.Path != "/koshop_ci_ephemeral" || u.RawQuery != "sslmode=disable" {
        t.Fatal("refusing non-CI PostgreSQL connection")
    }
    password, ok := u.User.Password()
    if !ok || password != "koshop_ci_synthetic_only" { t.Fatal("refusing non-CI PostgreSQL credentials") }
    conf := &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)}
    bootstrap, err := gorm.Open(postgres.Open(u.String()), conf)
    if err != nil { t.Fatal("ephemeral PostgreSQL connection failed") }
    pool, err := bootstrap.DB()
    if err != nil { t.Fatal("ephemeral pool unavailable") }
    t.Cleanup(func(){ _ = pool.Close() })
    var nonce [12]byte
    if _, err := rand.Read(nonce[:]); err != nil { t.Fatal(err) }
    schema := "koshop_ci_" + hex.EncodeToString(nonce[:])
    if err := bootstrap.Exec("CREATE SCHEMA "+schema).Error; err != nil { t.Fatal("isolated schema creation failed") }
    t.Cleanup(func(){ if err := bootstrap.Exec("DROP SCHEMA "+schema+" CASCADE").Error; err != nil { t.Error("isolated schema cleanup failed") } })
    q := u.Query()
    q.Set("search_path", schema)
    u.RawQuery = q.Encode()
    db, err := gorm.Open(postgres.Open(u.String()), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
    if err != nil { t.Fatal("isolated schema connection failed") }
    scoped, err := db.DB()
    if err != nil { t.Fatal(err) }
    scoped.SetMaxOpenConns(8)
    t.Cleanup(func(){ _ = scoped.Close() })
    var current string
    if err := db.Raw("SELECT current_schema()").Scan(&current).Error; err != nil || current != schema { t.Fatal("unexpected PostgreSQL schema") }
    if err := db.AutoMigrate(entities...); err != nil { t.Fatal(err) }
    return db
}

