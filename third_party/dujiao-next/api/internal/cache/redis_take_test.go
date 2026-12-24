package cache

import (
	"context"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

func TestTakeStringDisabledCacheFailsClosed(t *testing.T) {
	previous := redisEnabled
	redisEnabled = false
	t.Cleanup(func() { redisEnabled = previous })
	value, hit, err := TakeString(context.Background(), "synthetic")
	if err != nil || hit || value != "" {
		t.Fatalf("disabled cache returned a one-time record")
	}
}

// CI supplies a dedicated ephemeral Redis service. No production Redis or
// real authorization records are accessed. Concurrent claimers must observe
// exactly one synthetic receipt; a second claim is always a miss.
func TestTakeStringConcurrentRedis(t *testing.T) {
	addr := os.Getenv("KOSHOP_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("dedicated test Redis unavailable")
	}
	oldClient, oldPrefix, oldEnabled := redisClient, redisPrefix, redisEnabled
	client := redis.NewClient(&redis.Options{Addr: addr})
	redisClient = client
	redisPrefix = fmt.Sprintf("koshop-test-take-%d", time.Now().UnixNano())
	redisEnabled = true
	t.Cleanup(func() {
		_ = client.Close()
		redisClient, redisPrefix, redisEnabled = oldClient, oldPrefix, oldEnabled
	})
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := client.Ping(ctx).Err(); err != nil {
		t.Fatalf("dedicated test Redis unavailable: %v", err)
	}
	const key = "one-time-synthetic-state"
	const expected = "synthetic-receipt"
	if ok, err := SetNX(ctx, key, expected, time.Minute); err != nil || !ok {
		t.Fatalf("store synthetic state: hit=%v err=%v", ok, err)
	}
	type result struct {
		value string
		hit   bool
		err   error
	}
	const contenders = 32
	start := make(chan struct{})
	results := make(chan result, contenders)
	var wg sync.WaitGroup
	for i := 0; i < contenders; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			value, hit, err := TakeString(ctx, key)
			results <- result{value, hit, err}
		}()
	}
	close(start)
	wg.Wait()
	close(results)
	hits := 0
	for got := range results {
		if got.err != nil {
			t.Fatalf("atomic take: %v", got.err)
		}
		if got.hit {
			hits++
			if got.value != expected {
				t.Fatalf("unexpected synthetic record")
			}
		} else if got.value != "" {
			t.Fatalf("cache miss returned data")
		}
	}
	if hits != 1 {
		t.Fatalf("one-time state claimed %d times; want exactly one", hits)
	}
	if value, hit, err := TakeString(ctx, key); err != nil || hit || value != "" {
		t.Fatalf("consumed state must not be returned again")
	}
}
