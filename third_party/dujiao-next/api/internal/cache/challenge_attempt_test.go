package cache

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

func TestChallengeAttemptWithoutRedisFailsClosed(t *testing.T) {
	previous := redisEnabled
	redisEnabled = false
	t.Cleanup(func() { redisEnabled = previous })
	if a, err := BeginChallengeAttempt(context.Background(), "synthetic-fails", "synthetic-revoked", 5, time.Minute); a != nil || !errors.Is(err, ErrChallengeAttemptUnavailable) {
		t.Fatal("missing challenge storage must not permit verification")
	}
}

func setupChallengeAttemptRedis(t *testing.T) (context.Context, string, string) {
	t.Helper()
	addr := os.Getenv("KOSHOP_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("dedicated test Redis unavailable")
	}
	oldClient, oldEnabled := redisClient, redisEnabled
	client := redis.NewClient(&redis.Options{Addr: addr})
	redisClient, redisEnabled = client, true
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	prefix := fmt.Sprintf("koshop-test-challenge-%d", time.Now().UnixNano())
	fail, revoke := prefix+":fails", prefix+":revoked"
	t.Cleanup(func() {
		_ = client.Del(context.Background(), fail, revoke, revoke+":inflight").Err()
		_ = client.Close()
		redisClient, redisEnabled = oldClient, oldEnabled
		cancel()
	})
	if err := client.Ping(ctx).Err(); err != nil {
		t.Fatal(err)
	}
	return ctx, fail, revoke
}

func TestChallengeAttemptGateRedis(t *testing.T) {
	ctx, fail, revoke := setupChallengeAttemptRedis(t)
	const contenders = 32
	start := make(chan struct{})
	results := make(chan *ChallengeAttempt, contenders)
	unexpected := make(chan error, contenders)
	var wg sync.WaitGroup
	for i := 0; i < contenders; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			a, err := BeginChallengeAttempt(ctx, fail, revoke, 5, time.Minute)
			if err != nil && !errors.Is(err, ErrChallengeAttemptUnavailable) {
				unexpected <- err
			}
			results <- a
		}()
	}
	close(start)
	wg.Wait()
	close(results)
	close(unexpected)
	for err := range unexpected {
		t.Fatal(err)
	}
	var winner *ChallengeAttempt
	winners := 0
	for a := range results {
		if a != nil {
			winner = a
			winners++
		}
	}
	if winners != 1 {
		t.Fatalf("expected one verification owner, got %d", winners)
	}
	if _, err := winner.Finish(ctx, true); err != nil {
		t.Fatal(err)
	}
	if _, err := winner.Finish(ctx, true); !errors.Is(err, ErrChallengeAttemptUnavailable) {
		t.Fatal("same successful owner was reusable")
	}
	if a, err := BeginChallengeAttempt(ctx, fail, revoke, 5, time.Minute); a != nil || !errors.Is(err, ErrChallengeAttemptUnavailable) {
		t.Fatal("consumed challenge admitted another attempt")
	}
}

func TestChallengeAttemptBudgetRedis(t *testing.T) {
	ctx, fail, revoke := setupChallengeAttemptRedis(t)
	const max = 3
	for i := 1; i <= max; i++ {
		a, err := BeginChallengeAttempt(ctx, fail, revoke, max, time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		count, err := a.Finish(ctx, false)
		if err != nil || count != int64(i) {
			t.Fatalf("attempt %d: count=%d err=%v", i, count, err)
		}
	}
	if a, err := BeginChallengeAttempt(ctx, fail, revoke, max, time.Minute); a != nil || !errors.Is(err, ErrChallengeAttemptUnavailable) {
		t.Fatal("exhausted challenge admitted another verification")
	}
}

func TestChallengeAttemptRetiredOwnerRedis(t *testing.T) {
	ctx, fail, revoke := setupChallengeAttemptRedis(t)
	old, err := BeginChallengeAttempt(ctx, fail, revoke, 5, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate an expired lease, then a new owner. Do not wait on wall clock.
	if err := redisClient.Del(ctx, revoke+":inflight").Err(); err != nil {
		t.Fatal(err)
	}
	next, err := BeginChallengeAttempt(ctx, fail, revoke, 5, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.Finish(ctx, true); !errors.Is(err, ErrChallengeAttemptUnavailable) {
		t.Fatal("retired owner must not complete success")
	}
	if _, err := next.Finish(ctx, true); err != nil {
		t.Fatal(err)
	}
}
