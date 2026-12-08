"""Shared Procurement data in Supabase, with the same limited key as Price intelligence. Database side: docs/procurement-sync.sql.

Supabase holds the true copy; data/procurement.json is this computer's copy, which the screen reads. In that file, when sharing is on:
  pending  readings not yet sent          shared  products + shops known to be in Supabase
Everything is sent by itself, including what was collected before sharing was on (at the next sync).
"""
from __future__ import annotations

from datetime import datetime

from . import price_sync as S

STATE = {"error": None, "needs_sql": False, "last_sync": None}


def key(pid: str, site: str) -> str:
    return f"{pid}|{site}"


def enabled() -> bool:
    """A key is set and the Procurement tables are there (until the SQL has been run, the tab works on this computer only)."""
    return S.enabled() and not STATE["needs_sql"]


def _age(iso: str | None) -> float:
    return max((datetime.now() - datetime.fromisoformat(iso)).total_seconds(), 0) if iso else 0


def _time(ts) -> str | None:
    t = S._in(ts)
    return t.isoformat(timespec="seconds") if t else None


def choice_of(row: dict) -> dict:
    return {"pin": row.get("pin"), "rejected": row.get("rejected") or [], "version": row["version"], "by": row.get("updated_by")}


def push(store) -> int:
    """Send the readings waiting here. `store` is the procurement module (its file and lock)."""
    with store.LOCK:
        waiting = dict(store._load()["pending"])
    items = list(waiting.items())
    for i in range(0, len(items), S.BATCH):
        part = items[i:i + S.BATCH]
        rows = [{"product_id": k.rsplit("|", 1)[0], "site": k.rsplit("|", 1)[1], "hit": v["hit"], "age_seconds": _age(v["at"])} for k, v in part]
        S.remote().rpc("mi_price_proc_put_listings", {"p_rows": rows, "p_by": S.me()})
        with store.LOCK:
            data = store._load()
            for k, v in part:
                if data["pending"].get(k) == v:  # read again meanwhile: the newer one still waits
                    data["pending"].pop(k)
                data["shared"][k] = True
            store._save(data)
    return len(items)


def pull(store) -> None:
    listings = S.remote().select_all("mi_price_proc_listings", "product_id.asc,site.asc")
    choices = S.remote().select_all("mi_price_proc_choices", "product_id.asc,site.asc")
    with store.LOCK:
        data = store._load()
        for r in listings:
            k = key(r["product_id"], r["site"])
            data["shared"][k] = True
            if k in data["pending"]:
                continue
            row = data["prices"].setdefault(r["product_id"], {})
            at = _time(r["checked_at"])
            if r["hit"]:
                row[r["site"]] = {**r["hit"], "checked": at}
            else:
                row.pop(r["site"], None)
                data["looked"][k] = S._in(r["checked_at"]).timestamp()
            data["updated"] = max(data["updated"] or at, at)
        for r in choices:
            data["decisions"].setdefault(r["product_id"], {})[r["site"]] = choice_of(r)
        store._save(data)


def sync(store) -> dict:
    """Send what waits, fetch what others added. Problems are noted in STATE, never raised: the screen still shows what is here."""
    if not S.enabled():
        return {"enabled": False}
    try:
        S.remote().select("mi_price_proc_lock", {"select": "id", "limit": 1})
        STATE["needs_sql"] = False
        push(store)
        pull(store)
        upload(store)
        STATE.update(error=None, last_sync=datetime.now().isoformat(timespec="seconds"))
    except S.Refused as e:
        missing = "404" in str(e) or "does not exist" in str(e) or "Could not find" in str(e)
        STATE.update(needs_sql=missing, error=None if missing else f"Supabase refused: {e}")
    except S.Unreachable as e:
        STATE["error"] = str(e)
    return {"enabled": True, **STATE}


def unshared(data: dict) -> list[str]:
    """Listings collected here that Supabase has never had."""
    return [key(pid, s) for pid, row in data["prices"].items() for s in row if key(pid, s) not in data["shared"] and key(pid, s) not in data["pending"]]


def upload(store) -> int:
    """Send what was collected here before sharing was on. Called after pull, so what others already have is not sent over theirs."""
    with store.LOCK:
        data = store._load()
        for k in unshared(data):
            pid, site = k.rsplit("|", 1)
            hit = data["prices"][pid][site]
            data["pending"][k] = {"hit": hit, "at": hit.get("checked")}
        choices = [(pid, s, d) for pid, row in data["decisions"].items() for s, d in row.items() if not d.get("version") and (d.get("pin") or d.get("rejected"))]
        store._save(data)
    n = push(store)
    if not n and not choices:
        return 0
    for pid, site, d in choices:  # refused when someone already chose there: theirs is kept
        S.remote().rpc("mi_price_proc_save_choice", {"p_product": pid, "p_site": site, "p_pin": d.get("pin"), "p_rejected": d.get("rejected") or [], "p_expected": 0, "p_by": S.me()})
    pull(store)
    return n
