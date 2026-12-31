"""Answers remembered until the data changes, and a note of every slow request.

The data of this dashboard only changes when something is refreshed or edited, so a report asked for twice is not worked out twice.
An answer is dropped as soon as anything is edited (any request that is not a GET), a refresh job or price run finishes, or after TTL.
While a refresh is running nothing is taken from or put into the cache.
"""
import contextvars
import threading
import time
from collections import OrderedDict

from fastapi import Request
from fastapi.responses import Response

from . import core
from .core import app

TTL = 300                  # seconds: a backstop for anything that changes by itself (for example "today")
KEEP = 150                 # answers kept
BIGGEST = 4_000_000        # bytes: larger answers are not kept
SLOW = 1.0                 # seconds: slower requests are written to the server window
LIVE = ("/api/meta", "/api/jobs", "/api/health", "/api/update", "/api/refresh", "/api/prices/status", "/api/ad-image", "/api/geo/states", "/api/realtime", "/api/gmc/status", "/api/ingredients/images", "/api/ingredients/product")

QUIET = ("/api/journey-presets/match", "/api/prices/sync")  # POSTs that only read, or that call changed() themselves

_ANSWERS: OrderedDict = OrderedDict()
_PARTS: OrderedDict = OrderedDict()
_LOCK = threading.Lock()
_edits = 0
ACTIVE: contextvars.ContextVar = contextvars.ContextVar("cache_signature", default=None)  # set only while a cacheable request is served


def changed() -> None:
    """Something was edited: forget what was worked out before."""
    global _edits
    _edits += 1


def _price_job() -> dict:
    from .prices import PRICE_JOB  # here, not at the top: prices imports this module
    return PRICE_JOB


def _signature() -> tuple:
    price = _price_job()
    return (id(core.CON), _edits, core.JOB["finished"], price["run_id"], price["finished"])


def _busy(path: str) -> bool:
    """Is something writing what this page reads? A price run only writes price tables, so the other pages keep their cache."""
    return bool(core.JOB["running"] or core.PENDING["reapply"] or (_price_job()["running"] and path.startswith(("/api/price", "/api/alerts"))))


def _get(store: OrderedDict, key, signature):
    with _LOCK:
        hit = store.get(key)
        if hit and hit[0] == signature and time.monotonic() - hit[1] < TTL:
            store.move_to_end(key)
            return hit[2]
    return None


def _put(store: OrderedDict, key, signature, value) -> None:
    with _LOCK:
        store[key] = (signature, time.monotonic(), value)
        store.move_to_end(key)
        while len(store) > KEEP:
            store.popitem(last=False)


def memo(name: str, args: tuple, make):
    """A part several reports share (worked out once per data version). Outside a web request (tests, scripts) it is always worked out."""
    signature = ACTIVE.get()
    if signature is None:
        return make()
    key = (name, args, core.DEVICE.get(), core.SALES.get())
    value = _get(_PARTS, key, signature)
    if value is None:
        value = make()
        _put(_PARTS, key, signature, value)
    return value


def _note(path: str, started: float) -> None:
    took = time.perf_counter() - started
    if took >= SLOW:  # the path only: the filters can hold a phone number or an email
        print(f"slow request: {took:.1f}s {path}", flush=True)


@app.middleware("http")
async def _cache(request: Request, call_next):
    path = request.url.path
    if not path.startswith("/api/"):
        return await call_next(request)
    started = time.perf_counter()
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        edit = path not in QUIET
        if edit:
            changed()
        try:
            return await call_next(request)
        finally:
            if edit:
                changed()  # again: a report asked for while the edit was being saved must not be kept
            _note(path, started)
    calm = not _busy(path)
    use = calm and not path.startswith(LIVE)  # live pages are always answered afresh (their shared parts may still be remembered)
    signature = _signature()
    key = f"{path}?{request.url.query}"
    if use and (hit := _get(_ANSWERS, key, signature)):
        return Response(hit[0], media_type=hit[1], headers={"X-MI-Cache": "hit"})
    token = ACTIVE.set(signature if calm else None)
    try:
        response = await call_next(request)
    finally:
        ACTIVE.reset(token)
    kind = response.headers.get("content-type", "")
    if not (use and response.status_code == 200 and kind.startswith("application/json")):
        _note(path, started)
        return response
    body = b"".join([chunk async for chunk in response.body_iterator])
    _note(path, started)
    if len(body) <= BIGGEST and _signature() == signature and not _busy(path):
        _put(_ANSWERS, key, signature, (body, kind))
    return Response(body, status_code=200, headers=dict(response.headers))
