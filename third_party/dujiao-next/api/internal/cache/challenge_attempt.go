package cache

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

var ErrChallengeAttemptUnavailable = errors.New("challenge attempt unavailable")

// ChallengeAttempt owns one verification execution for one signed challenge.
// The same existing fail/revoked keys are shared with the login handlers.
// No auth session may be issued unless Finish atomically consumes this owner.
type ChallengeAttempt struct {
	client *redis.Client
	keys   []string
	owner  string
	max    int
	ttlMS  int64
}

// BeginChallengeAttempt serializes verification before checking the second
// factor. Redis or lock failure is fail-closed, never an unlimited-attempt path.
func BeginChallengeAttempt(ctx context.Context, failKey, revokedKey string, maxFailures int, ttl time.Duration) (*ChallengeAttempt, error) {
	client := Client()
	if client == nil || failKey == "" || revokedKey == "" || failKey == revokedKey || maxFailures <= 0 || ttl.Milliseconds() <= 0 {
		return nil, ErrChallengeAttemptUnavailable
	}
	a := &ChallengeAttempt{
		client: client, keys: []string{failKey, revokedKey, revokedKey + ":inflight"},
		owner: uuid.NewString(), max: maxFailures, ttlMS: ttl.Milliseconds(),
	}
	const begin = `
if redis.call("EXISTS", KEYS[2]) ~= 0 then return 0 end
local fails = tonumber(redis.call("GET", KEYS[1]) or "0")
if not fails or fails >= tonumber(ARGV[2]) then return 0 end
if redis.call("SET", KEYS[3], ARGV[1], "PX", ARGV[3], "NX") then return 1 end
return 0
`
	result, err := client.Eval(ctx, begin, a.keys, a.owner, a.max, a.ttlMS).Int64()
	if err != nil {
		return nil, err
	}
	if result != 1 {
		return nil, ErrChallengeAttemptUnavailable
	}
	return a, nil
}

// Finish commits the result exactly once. A success revokes the challenge;
// a failed verification charges one attempt, revokes at the configured
// limit and releases the owner. A stale/expired owner can never mint a token.
func (a *ChallengeAttempt) Finish(ctx context.Context, verified bool) (int64, error) {
	if a == nil || a.client == nil {
		return 0, ErrChallengeAttemptUnavailable
	}
	success := 0
	if verified {
		success = 1
	}
	const finish = `
if redis.call("GET", KEYS[3]) ~= ARGV[1] then return -1 end
if redis.call("EXISTS", KEYS[2]) ~= 0 then
  redis.call("DEL", KEYS[3]); return -1
end
local prior = tonumber(redis.call("GET", KEYS[1]) or "0")
if not prior or prior >= tonumber(ARGV[2]) then
  redis.call("SET", KEYS[2], "1", "PX", ARGV[3])
  redis.call("DEL", KEYS[3]); return -1
end
if tonumber(ARGV[4]) == 1 then
  redis.call("SET", KEYS[2], "1", "PX", ARGV[3])
  redis.call("DEL", KEYS[3]); return 0
end
local fails = redis.call("INCR", KEYS[1])
if redis.call("PTTL", KEYS[1]) < 0 then redis.call("PEXPIRE", KEYS[1], ARGV[3]) end
if fails >= tonumber(ARGV[2]) then redis.call("SET", KEYS[2], "1", "PX", ARGV[3]) end
redis.call("DEL", KEYS[3])
return fails
`
	result, err := a.client.Eval(ctx, finish, a.keys, a.owner, a.max, a.ttlMS, success).Int64()
	if err != nil {
		return 0, err
	}
	if result < 0 {
		return 0, ErrChallengeAttemptUnavailable
	}
	return result, nil
}
