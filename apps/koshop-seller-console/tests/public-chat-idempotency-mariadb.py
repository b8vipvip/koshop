"""Concurrent MariaDB regression for public buyer chat idempotency."""
from pathlib import Path
import subprocess
import tempfile
import time

WORKER = Path(__file__).with_name("public-chat-idempotency-mariadb.php")


def spawn(folder, mode, actor, case, kind):
    return subprocess.Popen(
        ["php", str(WORKER), str(folder), mode, actor, str(case), kind],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def result(proc):
    out, err = proc.communicate(timeout=12)
    assert proc.returncode == 0, (proc.returncode, err)
    return __import__("json").loads(out) if out else None


def wait_for(predicate, reason):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.05)
    raise AssertionError(reason)


def stop(proc):
    if proc is not None and proc.poll() is None:
        proc.kill()
    if proc is not None:
        proc.communicate()


def verify(folder, case, kind, expected_count=1):
    messages, ledger = result(spawn(folder, "verify", "V", case, kind))
    assert len(messages) == len(ledger) == expected_count, (messages, ledger)
    if expected_count:
        assert int(messages[0]["id"]) == int(ledger[0]["message_id"])
        assert ledger[0]["action"] == f"public_{kind}"
        assert messages[0]["msg"] == "Synthetic public payload"


def run_concurrent_case(case, kind, first_mode, follow_mode):
    with tempfile.TemporaryDirectory(prefix=f"koshop-public-{kind}-") as tmp:
        folder = Path(tmp)
        first = spawn(folder, first_mode, "A", case, kind)
        follower = None
        try:
            wait_for(lambda: (folder / "callback-A").exists(), "First public request did not enter its transaction")
            follower = spawn(folder, follow_mode, "B", case, kind)
            wait_for(
                lambda: (folder / "follower-connection").exists()
                and result(spawn(folder, "check-lock", "L", case, kind)),
                "Second public request did not wait on the unique idempotency key",
            )
            assert not (folder / "callback-B").exists()
            (folder / "release").touch()
            one, two = result(first), result(follower)
            verify(folder, case, kind)
            if first_mode == "rollback":
                assert one == {"rolledBack": True} and two["ok"] and not two.get("idempotentReplay"), (one, two)
                assert (folder / "callback-B").exists()
            elif follow_mode == "conflict":
                assert one["ok"] and two == {"status": 409}, (one, two)
                assert not (folder / "callback-B").exists()
            else:
                assert one["message"] == two["message"] and two.get("idempotentReplay"), (one, two)
                assert not (folder / "callback-B").exists()
            print(f"{kind} {first_mode}/{follow_mode}: exactly one durable message and ledger row")
        finally:
            stop(follower)
            stop(first)


def run_lost_response(case, kind):
    with tempfile.TemporaryDirectory(prefix=f"koshop-public-lost-{kind}-") as tmp:
        folder = Path(tmp)
        first = spawn(folder, "lost-response", "A", case, kind)
        try:
            wait_for(lambda: (folder / "committed").exists(), "Public request did not commit before simulated response loss")
            first.kill()
            first.communicate(timeout=5)
            retry = spawn(folder, "replay", "B", case, kind)
            replay = result(retry)
            assert replay["ok"] and replay.get("idempotentReplay"), replay
            assert not (folder / "callback-B").exists()
            verify(folder, case, kind)
            status = result(spawn(folder, "status", "S", case, kind))
            assert status["status"] == "committed" and status["message"]["id"] == replay["message"]["id"], status
            print(f"{kind} commit/kill/retry/status: original message replayed")
        finally:
            stop(first)


if __name__ == "__main__":
    result(spawn(".", "init", "I", 0, "text"))
    for kind, base in (("text", 10), ("card", 20), ("media", 30)):
        run_concurrent_case(base, kind, "commit", "replay")
        run_concurrent_case(base + 1, kind, "commit", "conflict")
        run_concurrent_case(base + 2, kind, "rollback", "replay")
        run_lost_response(base + 3, kind)
    assert result(spawn('.', 'locked-session', 'A', 0, 'text')) == {'authorized': True}
    print('MariaDB locked buyer session: stale hash denied, current session allowed, revoked replay denied')
