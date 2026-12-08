"""Two simulated computers sharing Procurement through the real SQL, via the local stand-in API (npm run bridge). Nothing touches production."""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ["PRICES_SUPABASE_KEY"] = ""  # never the real one
import requests
from fastapi import HTTPException

from mi import price_sync as S, procure as R, procure_sync as Y

BASE = "http://127.0.0.1:54999"
admin = lambda sql: requests.post(f"{BASE}/__sql", json={"sql": sql}).json()
down = lambda v: requests.post(f"{BASE}/__down", json={"down": v})
URL = "https://maccaron.in/en/products/a/1"
HIT = {"name": "A", "price": 100, "in_stock": True, "url": URL, "sure": False}
R.price_catalogue = lambda: [{"product_id": "P/1", "name": "A", "brand": "B", "category": "C", "size": "30ml", "mrp": 200.0, "price": 150.0, "barcode": None, "image": None}]
folder = tempfile.TemporaryDirectory()


def use(name, shared=True):
    os.environ["PRICES_NAME"] = name
    R.FILE = Path(folder.name) / f"{name}.json"
    S.REMOTE = S.Remote(BASE, "test-key") if shared else None
    Y.STATE.update(error=None, needs_sql=False)


def row():
    return R.procurement()["rows"][0]


def decide(action, url=URL):
    R.procurement_match(R.Decision(product_id="P/1", site="maccaron", action=action, url=url))


def refused(code, fn):
    try:
        fn()
    except HTTPException as e:
        assert e.status_code == code, e.detail
        return
    raise AssertionError("not refused")


# collected before sharing: sent by itself at the next sync
use("A", shared=False)
R._keep("P/1", "maccaron", HIT)
use("B")
Y.sync(R)
assert not row()["sites"]
use("A")
assert Y.sync(R)["error"] is None
use("B")
Y.sync(R)
assert row()["sites"]["maccaron"]["price"] == 100
print("ok  upload and download")

# a choice reaches the other computer, and an out-of-date screen is refused
decide("confirm")
use("A")
refused(409, lambda: decide("reject"))
assert row()["sites"]["maccaron"]["sure"] and row()["best"] == "maccaron"
decide("reject")
use("B")
Y.sync(R)
assert not row()["sites"]
decide("clear", None)
assert not row()["decisions"]
print("ok  choices")

# one computer reads at a time; its readings arrive at the other
use("A")
token = R._take_turn()
use("B")
refused(409, R._take_turn)
use("A")
R._keep("P/1", "maccaron", {**HIT, "price": 90})
Y.push(R)
S.remote().rpc("mi_price_proc_lock_release", {"p_token": token})
use("B")
S.remote().rpc("mi_price_proc_lock_release", {"p_token": R._take_turn()})
assert row()["sites"]["maccaron"]["price"] == 90
print("ok  lock and readings")

# an older reading never replaces a newer one; "not found" is shared too
S.remote().rpc("mi_price_proc_put_listings", {"p_rows": [{"product_id": "P/1", "site": "maccaron", "hit": {**HIT, "price": 1}, "age_seconds": 3600}], "p_by": "old"})
Y.sync(R)
assert row()["sites"]["maccaron"]["price"] == 90
R._keep("P/1", "maccaron", None)
Y.push(R)
use("A")
Y.sync(R)
assert not row()["sites"]
print("ok  newest wins")

# offline: nothing is changed
down(True)
refused(503, lambda: decide("reject"))
refused(503, R._take_turn)
down(False)
assert not row()["decisions"]
print("ok  offline")

for table in ("listings", "choices", "lock"):
    got = admin(f"select has_table_privilege('anon', 'mi_price_proc_{table}', 'select') a, has_table_privilege('mi_price_writer', 'mi_price_proc_{table}', 'insert') w")[0]
    assert got == {"a": False, "w": False}, got
assert admin("select has_function_privilege('anon', 'mi_price_proc_lock_acquire(text)', 'execute') a")[0]["a"] is False
print("ok  permissions")
folder.cleanup()
