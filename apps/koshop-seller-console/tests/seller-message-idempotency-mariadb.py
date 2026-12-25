"""Isolated MariaDB regression for two concurrent seller replies."""
import json
from pathlib import Path
import subprocess
import tempfile
import time

WORKER = Path(__file__).with_name("seller-message-idempotency-mariadb.php")


def spawn(folder, mode, actor, case):
    return subprocess.Popen(
        ["php", str(WORKER), str(folder), mode, actor, str(case)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def result(proc):
    out, err = proc.communicate(timeout=10)
    assert proc.returncode == 0, (proc.returncode, err)
    return json.loads(out) if out else None


def wait_for(predicate, reason):
    deadline = time.monotonic() + 4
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


def run_case(case, first_mode, follow_mode):
    with tempfile.TemporaryDirectory(prefix="koshop-send-ci-") as tmp:
        folder = Path(tmp)
        first = spawn(folder, first_mode, "A", case)
        follower = None
        try:
            wait_for(lambda: (folder / "callback-A").exists(), "First transaction did not reach its callback")
            follower = spawn(folder, follow_mode, "B", case)
            wait_for(
                lambda: (folder / "follower-connection").exists()
                and result(spawn(folder, "check-lock", "L", case)),
                "Follower did not wait in a ledger statement on a separate MariaDB connection",
            )
            assert not (folder / "callback-B").exists()
            (folder / "release").touch()
            one, two = result(first), result(follower)
            messages, ledger = result(spawn(folder, "verify", "V", case))
            assert len(messages) == len(ledger) == 1, (messages, ledger)
            assert int(messages[0]["id"]) == int(ledger[0]["message_id"])
            assert messages[0]["msg"] == "Synthetic payload"
            if first_mode == "rollback":
                assert one == {"rolledBack": True} and two["ok"] and not two.get("idempotentReplay")
                assert (folder / "callback-B").exists()
                assert int(two["message"]["id"]) == int(messages[0]["id"])
            elif follow_mode == "conflict":
                assert one["ok"] and two == {"status": 409}
                assert not (folder / "callback-B").exists()
                assert int(one["message"]["id"]) == int(messages[0]["id"])
            else:
                assert one["message"] == two["message"] and two["idempotentReplay"]
                assert not (folder / "callback-B").exists()
                assert int(one["message"]["id"]) == int(messages[0]["id"])
            print(f"{first_mode}/{follow_mode}: one persisted message and one matching ledger entry")
        finally:
            stop(follower)
            stop(first)


def run_lost_response_after_commit(case):
    with tempfile.TemporaryDirectory(prefix="koshop-send-lost-response-") as tmp:
        folder = Path(tmp)
        first = spawn(folder, "lost-response", "A", case)
        try:
            wait_for(lambda: (folder / "committed").exists(),
                     "First request did not commit before simulated response loss")
            first.kill()
            first.communicate(timeout=5)
            retry = spawn(folder, "replay", "B", case)
            replay = result(retry)
            assert replay["ok"] and replay.get("idempotentReplay"), replay
            assert not (folder / "callback-B").exists(), "A lost-response retry must not execute message creation"
            messages, ledger = result(spawn(folder, "verify", "V", case))
            assert len(messages) == len(ledger) == 1, (messages, ledger)
            assert int(messages[0]["id"]) == int(ledger[0]["message_id"])
            assert messages[0]["msg"] == "Synthetic payload"
            print("commit/kill-before-response/retry: one persisted message and cached replay")
        finally:
            stop(first)


if __name__ == "__main__":
    result(spawn(".", "init", "I", 0))
    result(spawn(".", "status-seed", "S", 91))
    committed = result(spawn(".", "status", "S", 91))
    assert committed["status"] == "committed" and committed["message"]["id"] == 77, committed
    missing = result(spawn(".", "status-missing", "S", 91))
    assert missing["status"] == "not_found", missing
    print("send status endpoint helper: committed replay and not-found states")
    for case, (first_mode, follow_mode) in enumerate(
        [("commit", "replay"), ("commit", "conflict"), ("rollback", "replay")],
        start=44,
    ):
        run_case(case, first_mode, follow_mode)
    run_lost_response_after_commit(47)
    assert result(spawn(".", "authorization", "A", 200)) == {"authorized": True}
    print("MariaDB locked seller ownership: denied transferred send, authorized send, denied closed/transferred replay")

    assert result(spawn(".", "retention", "R", 0)) == {"retained": True, "seller": 1, "buyer": 1}
    print("MariaDB aged seller/buyer identity: unrelated sends retain both committed receipts, no duplicate physical messages")

    assert result(spawn(".", "compact-retention", "C", 0)) == {"archived": True, "seller": 1, "buyer": 1, "blocked": 4}
    print("MariaDB bounded chat receipt compaction: dry run unchanged, two fences retained, replay blocked, four unsafe rows preserved")
