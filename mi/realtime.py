"""Real Time: one day's sessions (today, live, unless another date is asked for), built from Supabase `event_log` (not from the local DuckDB copy,
which only moves on Refresh).

Read-only: it uses the same GET-only client as the extract. The API keeps today's events in memory and, on each request, pulls only what is
new (a small overlap is re-read and removed by event id). The day is the IST calendar day; at midnight the memory starts again.
An earlier day is read once and kept in memory (the last few asked for), and its sessions are built the same way, so days can be compared.
That read comes from the local copy's raw_event_log when it holds the whole day (see _local_day), else from Supabase; the answer says which (`source`).
The exclusion rules (internal / test / bot traffic) are applied to the raw rows here, so the page matches the other pages' "hide internal" default.
"""
import json
import re
import threading
import time
from collections import Counter, OrderedDict
from datetime import date as Date, datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

from fastapi import HTTPException

from .core import app, q
from .meta import campaign_names
from .payload import event_params, flat_payload, match_score
from .sessions import _event_details, _raw_record
from .supa import ReadOnlySupabase
from .transform import DEFAULT_RULES

IST = timezone(timedelta(hours=5, minutes=30))
PAGE = 1000
OVERLAP = timedelta(seconds=45)  # events can be stored a little out of order: always re-read the last 45 seconds
MIN_GAP_S = 3.0                  # several open tabs never hit Supabase more often than this
LIVE_S = 300                     # a session with an event in the last 5 minutes is "live"
MAX_SESSIONS = 5000              # rows sent to the page (newest activity first); the totals still count every session
KEEP_DAYS = 6                    # earlier days kept in memory: the one on screen, up to three compared with it, and a couple more
SETTLED = timedelta(minutes=10)  # a day read this long after its midnight is complete
COLUMNS = ("id,session_id,visitor_id,user_id,user_name,event_name,page_link,referrer,device,browser,city,region,country,ip_address,"
           "created_at,value,extra_data")

# ---------------------------------------------------------------- what an event means (a port of event_key() in transform.py)
_KEYS = {
    "order_placed": "order_placed", "page_viewed_checkout_success": "order_placed",
    "clicked_pay_now": "pay_started", "payment_started": "pay_started", "payment_success": "pay_started",
    "page_viewed_checkout": "checkout_view", "page_view_checkout": "checkout_view", "clicked_checkout": "checkout_view",
    "clicked_checkout_cart_drawer": "checkout_view", "clicked_my_cart_login_to_checkout": "checkout_view",
    "address_field_filled": "address", "clicked_save_address": "address", "delivery_location_set": "address",
    "payment_cancelled": "payment_failed", "payment_failed": "payment_failed",
    "add_to_cart": "add_to_cart", "clicked_buy_now_product_detail": "add_to_cart", "clicked_buy_bundle": "add_to_cart",
    "view_cart": "view_cart", "clicked_open_cart": "view_cart", "clicked_open_cart_navbar": "view_cart", "clicked_view_cart": "view_cart",
    "page_viewed_product_detail": "product_view", "page_view_product_detail": "product_view", "product_viewed": "product_view",
    "quiz_completed": "quiz_completed", "quiz_submited": "quiz_completed", "quiz_started": "quiz_started",
    "login_successful": "login", "otp_verified": "login", "existing_user_login": "login",
    "search_performed": "search", "assistant_opened": "assistant", "assistant_message_sent": "assistant",
    "added_to_wishlist": "wishlist",
}
KEY_LABEL = {"order_placed": "Ordered", "pay_started": "Payment", "checkout_view": "Checkout", "add_to_cart": "Added to cart",
             "product_view": "Viewed product", "search": "Searched", "login": "Logged in", "quiz_completed": "Quiz done",
             "assistant": "Asked Roop"}
# furthest step reached, highest wins
_STAGE = {"product_view": 1, "add_to_cart": 2, "view_cart": 2, "checkout_view": 3, "address": 3, "pay_started": 4, "order_placed": 5}
STAGES = ["Browsing", "Product", "Cart", "Checkout", "Payment", "Ordered"]


_PRICE_KEYS = ("product_view", "add_to_cart", "wishlist", "order_placed")  # the events with Compare prices: price_shoppers._EVENT_KEYS / _EVENT_NAMES
_PRICE_NAMES = ("removed_from_wishlist", "moved_cart_item_to_wishlist", "clicked_favorite_item")


def event_key(name: str | None) -> str | None:
    n = name or ""
    if n in _KEYS:
        return _KEYS[n]
    if n.startswith("clicked_add_to_cart"):
        return "add_to_cart"
    if n.startswith("page_view_products_"):
        return "product_view"
    return None


def _is_pageview(n: str) -> bool:
    return n in ("page_viewed", "page_view") or n.startswith("page_view_")


# ---------------------------------------------------------------- reading Supabase
_lock = threading.Lock()
_rt_state = {"day": None, "events": {}, "cursor": None, "pulled_at": 0.0, "error": None, "as_of": None}


def _day_start(now: datetime | None = None) -> datetime:
    n = (now or datetime.now(IST)).astimezone(IST)
    return n.replace(hour=0, minute=0, second=0, microsecond=0)


def _between(start: datetime, end: datetime | None):
    """The created_at filter: from `start`, and before `end` when there is one."""
    return f"gte.{start.isoformat()}" if end is None else [f"gte.{start.isoformat()}", f"lt.{end.isoformat()}"]


def _fetch(sb, start: datetime, end: datetime | None = None) -> list[dict]:
    """Every event with created_at >= start (and < end, when given), paged by created_at."""
    out, cursor = [], start
    while True:
        rows = sb.select("event_log", {"select": COLUMNS, "created_at": _between(cursor, end), "order": "created_at.asc,id.asc", "limit": PAGE})
        out.extend(rows)
        if len(rows) < PAGE:
            return out
        last = datetime.fromisoformat(rows[-1]["created_at"])
        first = datetime.fromisoformat(rows[0]["created_at"])
        cursor = last if last > first else last + timedelta(microseconds=1)


def _local_rows(sql_where: str, args: list) -> list[dict]:
    """Rows of the local copy's raw_event_log in the shape Supabase answers with (created_at as text, the payload as text)."""
    rows = q(f"SELECT {COLUMNS.replace('extra_data', 'extra_data::VARCHAR AS extra_data')} FROM raw_event_log WHERE {sql_where} ORDER BY created_at, id", args)
    for r in rows:
        if isinstance(r["created_at"], datetime):
            r["created_at"] = r["created_at"].isoformat()
    return rows


def _local_synced_after(moment: datetime) -> bool:
    """True when the last successful pull of events into the local copy finished after `moment`. A pull that failed leaves no row, so this
    also says the copy is not behind that moment because of a crashed run."""
    got = q("SELECT max(finished_at) AS t FROM etl_runs WHERE step = 'extract:event_log'")
    t = got[0]["t"] if got else None
    return t is not None and t.astimezone(IST) >= moment  # finished_at is the computer's own clock, written without a zone


def _local_day(start: datetime, end: datetime) -> list[dict] | None:
    """One earlier day's events from the local copy, or None when the copy cannot be trusted to hold all of them (never pulled after that day
    ended, rows missing, the day purged, any error): the caller then reads Supabase, as before.
    Trusted means: a pull finished at least SETTLED after the day's midnight, and the local row count for the day equals Supabase's own count
    (one small request). When that count cannot be had, the pull time alone decides."""
    try:
        if not _local_synced_after(end + SETTLED):
            return None
        have = q("SELECT count(*) AS n FROM raw_event_log WHERE created_at >= ? AND created_at < ?", [start, end])[0]["n"]
        if not have:
            return None
        try:
            want = ReadOnlySupabase().count("event_log", {"created_at": _between(start, end)})
        except Exception:
            want = None
        if want is not None and want != have:
            return None
        return _local_rows("created_at >= ? AND created_at < ?", [start, end])
    except Exception:
        return None


def _prod_payload(flat: dict) -> str:
    """The few payload fields that say which product an event is about (what the price pop-up's matcher reads), as JSON."""
    items = flat.get("items")
    if isinstance(items, list):
        items = [{k: i[k] for k in ("item_id", "item_name", "price") if i.get(k) is not None} for i in items[:20] if isinstance(i, dict)]
    elif not isinstance(items, str) or len(items) > 4000:
        items = None
    keep = {"items": items, "product_id": flat.get("product_id"), "productId": flat.get("productId"), "productName": flat.get("productName")}
    return json.dumps({k: v for k, v in keep.items() if v not in (None, "", [])}, ensure_ascii=False, default=str)


def _slim_event(r: dict) -> dict:
    """What the page needs from one row (the payload is read once and not kept)."""
    flat = flat_payload(r.get("extra_data"), r.get("value"))
    sid = (r.get("session_id") or "").strip() or flat.get("sessionId") or "unknown"
    ts = datetime.fromisoformat(r["created_at"]).astimezone(timezone.utc)
    detail = next((str(flat[k]) for k in ("productName", "item_name", "search_term", "order_id", "paymentMethod", "pincode") if flat.get(k)), None)
    pin = next((str(flat[k]).strip() for k in ("pincode", "addressPincode", "deliveryPincode") if flat.get(k)), None)
    name = r.get("event_name") or ""
    prod = None
    if event_key(name) in _PRICE_KEYS or name in _PRICE_NAMES:  # a view, cart, wishlist or order: kept for the Prices column
        prod = {"x": _prod_payload(flat), "product_name": flat.get("productName") or flat.get("item_name"), "order_id": flat.get("order_id")}
    delivery_city = next((str(flat[k]).strip() for k in ("deliveryCity", "addressCity", "shippingCity") if flat.get(k)), None)
    delivery_state = next((str(flat[k]).strip() for k in ("deliveryState", "addressState", "shippingState") if flat.get(k)), None)
    return {"id": r["id"], "ts": ts, "session": sid, "name": r.get("event_name") or "",
            "visitor": (r.get("visitor_id") or "").strip() or flat.get("visitorId"),
            "user_id": (r.get("user_id") or "").strip().lower() or (str(flat.get("userId") or "").lower() or None),
            "user_name": None if str(r.get("user_name") or "").strip().lower() in ("", "guest") else r.get("user_name"), "page": r.get("page_link") or "", "referrer": (r.get("referrer") or flat.get("referrer") or ""),
            "device": r.get("device") or flat.get("device"), "browser": r.get("browser") or "",
            "city": r.get("city") or flat.get("city"), "region": r.get("region") or flat.get("region"),
            "country": r.get("country") or flat.get("country"), "ip": r.get("ip_address") or flat.get("ip"), "detail": detail,
            "pincode": pin, "delivery_city": delivery_city, "delivery_state": delivery_state, "prod": prod,
            "phone": re.sub(r"\D", "", str(flat.get("phone") or ""))[-10:] or None}


def refresh(force: bool = False) -> dict:
    """Pull what is new since the last call (at most every MIN_GAP_S). Returns the in-memory state."""
    with _lock:
        now = time.monotonic()
        today = _day_start()
        if _rt_state["day"] != today.date():
            _rt_state.update(day=today.date(), events={}, cursor=None, as_of=None, error=None, pulled_at=0.0)
        if not force and now - _rt_state["pulled_at"] < MIN_GAP_S and _rt_state["as_of"]:
            return _rt_state
        start = today if _rt_state["cursor"] is None else max(today, _rt_state["cursor"] - OVERLAP)
        try:
            rows = _fetch(ReadOnlySupabase(), start)
        except Exception as e:  # keep showing what we have; the page says the feed is behind
            _rt_state["error"] = str(e)[:200]
            _rt_state["pulled_at"] = now
            return _rt_state
        ev = _rt_state["events"]
        for r in rows:
            if r["id"] not in ev:
                ev[r["id"]] = _slim_event(r)
        if ev:
            _rt_state["cursor"] = max(e["ts"] for e in ev.values()).astimezone(IST)
        else:
            _rt_state["cursor"] = today
        _rt_state.update(error=None, pulled_at=now, as_of=datetime.now(IST))
        return _rt_state


# ---------------------------------------------------------------- earlier days
_past: OrderedDict = OrderedDict()  # date -> {"events", "as_of", "error"}, the least recently asked for first
_past_lock = threading.Lock()
_day_locks: dict = {}               # one per date, so two requests for a day read it once and today's polling never waits for it


def _parse_day(text: str | None) -> Date | None:
    """The date asked for, or None for today."""
    if not text:
        return None
    try:
        day = Date.fromisoformat(text)
    except ValueError:
        raise HTTPException(400, "date must be YYYY-MM-DD")
    today = _day_start().date()
    if day > today:
        raise HTTPException(400, "That date has not happened yet")
    return None if day == today else day


def _bounds(day: Date) -> tuple[datetime, datetime]:
    start = datetime(day.year, day.month, day.day, tzinfo=IST)
    return start, start + timedelta(days=1)


def past_day(day: Date, force: bool = False) -> dict:
    """All events of an earlier day, from memory when it was already read in full."""
    start, end = _bounds(day)
    with _past_lock:
        lock = _day_locks.setdefault(day, threading.Lock())
    with lock:
        with _past_lock:
            got = _past.get(day)
        # a day read just after its midnight may still be missing events that were stored late: read it again after a minute
        if got and not force and (got["as_of"] >= end + SETTLED or datetime.now(IST) - got["as_of"] < timedelta(seconds=60)):
            with _past_lock:
                if day in _past:
                    _past.move_to_end(day)
            return got
        rows, source = (None if force else _local_day(start, end)), "local"  # the local copy first (fast); Supabase when it lacks any of the day
        if rows is None:
            source = "supabase"
            try:
                rows = _fetch(ReadOnlySupabase(), start, end)
            except Exception as e:
                if got:
                    return {**got, "error": str(e)[:200]}
                raise HTTPException(502, f"Could not read {day} from Supabase: {str(e)[:200]}")
        got = {"events": {r["id"]: _slim_event(r) for r in rows}, "as_of": datetime.now(IST), "error": None, "source": source}
        with _past_lock:
            _past[day] = got
            _past.move_to_end(day)
            while len(_past) > KEEP_DAYS:
                _past.popitem(last=False)
        return got


# ---------------------------------------------------------------- hiding internal / test / bot traffic
_BOT = re.compile(r"\bbot\b|bot/|crawler|spider|headless|externalads|facebookexternalhit|lighthouse|pagespeed|pingdom", re.I)


def _host(link: str) -> str:
    m = re.match(r"^https?://([^/?#]+)", link or "", re.I)
    return m.group(1).lower() if m else ("app.roopsee" if (link or "").startswith("Android app:") else "")


def _path(link: str) -> str:
    if (link or "").startswith("Android app:"):
        return re.sub(r"[?#].*$", "", link[12:].strip()) or "/"
    m = re.match(r"^https?://[^/?#]+(/[^?#]*)?", link or "", re.I)
    return (m.group(1) if m and m.group(1) else "/")


_rules_fault = {"msg": None}  # why the exclusion list could not be read the last time it was asked for (None: it was read)


def _rules() -> list[tuple[str, str]]:
    """The active exclusion rules, as the other pages use them. When the local database cannot be read (not built yet, or busy) the built-in
    defaults stand in and the page is told, so internal traffic is not shown as real without a word."""
    try:
        got = [(r["kind"], str(r["v"]).strip().lower()) for r in q("SELECT kind, lower(trim(value)) AS v FROM exclusions WHERE active AND trim(value) <> ''")]
        _rules_fault["msg"] = None
        return got
    except Exception as e:
        _rules_fault["msg"] = (str(e).strip() or e.__class__.__name__)[:120]
        return [(kind, str(v).strip().lower()) for kind, v, _ in DEFAULT_RULES]


EARLIER_TTL = 60
_earlier_cache = {"at": -1e9, "visitors": {}, "users": {}}


def _earlier() -> dict:
    """Visitors and accounts the other pages already hide (the local copy's excluded_visitors / excluded_users, which hold what was found on earlier
    days too). They change on Refresh or when the exclusions are edited, so they are read at most once a minute."""
    now = time.monotonic()
    if now - _earlier_cache["at"] >= EARLIER_TTL:
        try:
            visitors = {str(r["visitor_key"]): r["reason"] for r in q("SELECT visitor_key, reason FROM excluded_visitors")}
            users = {str(r["user_id"]).lower(): r["reason"] for r in q("SELECT user_id, reason FROM excluded_users")}
        except Exception:  # no local copy yet: only what today's events show
            visitors, users = {}, {}
        _earlier_cache.update(at=now, visitors=visitors, users=users)
    return _earlier_cache


_STAFF_ROLES = ("admin", "rider", "doctor")
_COUNTRY = {"in": "india", "us": "united states", "sg": "singapore", "cn": "china", "gb": "united kingdom", "jp": "japan"}  # as in transform.py


def _low(x) -> str:
    return str(x or "").strip().lower()


def _digits10(x) -> str:
    return re.sub(r"\D", "", str(x or ""))[-10:]


def _country_key(c) -> str:
    """The country the way the other pages name it (IN -> india), lower case."""
    c = _low(c)
    return _COUNTRY.get(c, c)


def _browser_n(b) -> str:
    """The browser the way the other pages name it: a full user-agent string becomes Chrome / Android WebView / Other."""
    b = str(b or "")
    if b.startswith("Mozilla/"):
        return "Android WebView" if "; wv)" in b else "Chrome" if "Chrome" in b else "Other"
    return "" if b in ("", "Unknown Browser") else b


def _ref_host(ref: str) -> str:
    m = re.match(r"^(?:https?://)?([^/?#]+)", ref or "", re.I)
    return re.sub(r"^www\.", "", m.group(1).lower()) if m else ""


def _hit(e: dict, kind: str, v: str, acct: dict | None = None) -> tuple[bool, bool]:
    """(matches, hides the whole visitor) for one rule on one event. `acct` is the logged-in account's row (name, email, phone_no, role), when there is one.
    Same meaning as EXCL_JOINS / RULE_SQL in transform.py. source / campaign / channel rules judge the whole visit: see _attribution_hit."""
    acct = acct or {}
    if kind == "name":
        return v in (_low(e["user_name"]), _low(acct.get("name"))), True
    if kind == "ip":
        ip = str(e["ip"] or "")
        return (ip.startswith(v[:-1]) if v.endswith("*") else ip == v), False
    if kind == "session_id":
        return _low(e["session"]) == v, False
    if kind == "user_id":
        return _low(e["user_id"]) == v, True
    if kind == "visitor_id":
        return _low(e["visitor"]) == v, True
    if kind == "phone":
        want = _digits10(v)
        return bool(want) and want == (e.get("phone") or _digits10(acct.get("phone_no"))), True
    if kind == "email":
        mail = _low(acct.get("email"))
        return bool(mail) and (mail == v or (v.startswith("@") and mail.endswith(v))), True
    if kind == "host":
        return _host(e["page"]) == v, False
    if kind == "country":
        return _country_key(e["country"]) == v, False
    if kind in ("region", "city"):
        return _low(e[kind]) == v, False
    if kind == "device":
        return _low(e["device"]) == v, False
    if kind == "browser":
        return v in (_low(_browser_n(e["browser"])), _low(e["browser"])), False
    if kind == "any_text":
        blob = "|".join(_low(x) for x in (e["user_name"], acct.get("name"), e["ip"], e["session"], e["visitor"], e["user_id"], e.get("phone") or _digits10(acct.get("phone_no")),
                                          acct.get("email"), e["page"], _ref_host(e["referrer"]), e["city"]))
        return v in blob, True
    if kind == "rule":
        if v == "staff_roles":
            return _low(acct.get("role")) in _STAFF_ROLES, True
        if v == "dev_hosts":
            h = _host(e["page"])
            return h.endswith(".vercel.app") or h.startswith("localhost:") or h.startswith("127."), False
        if v == "admin_pages":
            return _path(e["page"]).startswith("/admin"), True
        if v == "crawler_ua":
            return bool(_BOT.search(e["browser"] or "")), False
        if v == "non_india":
            c = _country_key(e["country"])
            return bool(c) and c != "india", False
    return False, False  # source / campaign / channel (see _attribution_hit), and rules that are not about visits (real_customer, staff_orders)


NEEDS_ACCOUNT = ("name", "phone", "email", "any_text")


def _needs_account(rules) -> bool:
    return any(k in NEEDS_ACCOUNT or (k == "rule" and v == "staff_roles") for k, v in rules)


def _attribution_hit(raw: list[dict], rules) -> str | None:
    """source / campaign / channel rules: judged on how the visit arrived, like the other pages (the reason, or None)."""
    mine = [(k, v) for k, v in rules if k in ("source", "campaign", "channel")]
    if not mine:
        return None
    first = raw[0]
    got = {"source": _low(_source(first).split(" / ")[0]), "channel": _low(_channel(first)), "campaign": _low(_utm(raw)[2]) or "(not set)"}
    return next((f"{k}:{v}" for k, v in mine if got[k] == v), None)


def _excluded(events: list[dict], rules=None, people: dict | None = None, earlier: dict | None = None) -> tuple[set, dict]:
    """(sessions to hide, reason per session). A rule that names a person hides all of that visitor's, and that account's, sessions in these events;
    visitors and accounts the other pages already hide (found on earlier days too) stay hidden."""
    rules = _rules() if rules is None else rules
    people = people or {}
    earlier = earlier or {"visitors": {}, "users": {}}
    seen_v, seen_u = earlier["visitors"], earlier["users"]
    bad_s, bad_v, bad_u, why = set(), set(), set(), {}
    for e in events:
        sid = e["session"]
        acct = people.get(e["user_id"]) if e["user_id"] else None
        for kind, v in rules:
            hit, by_visitor = _hit(e, kind, v, acct)
            if hit:
                bad_s.add(sid)
                why.setdefault(sid, f"{kind}:{v}")
                if by_visitor:
                    if e["visitor"]:
                        bad_v.add(e["visitor"])
                    if e["user_id"]:
                        bad_u.add(e["user_id"])
        if e["visitor"] in seen_v:
            bad_s.add(sid)
            why.setdefault(sid, f"earlier: {seen_v[e['visitor']]}")
        elif e["user_id"] in seen_u:
            bad_s.add(sid)
            why.setdefault(sid, f"earlier: {seen_u[e['user_id']]}")
    if bad_v or bad_u:
        for e in events:
            sid = e["session"]
            if sid in bad_s:
                continue
            if e["visitor"] and e["visitor"] in bad_v:
                bad_s.add(sid)
                why[sid] = "same visitor as an excluded one"
            elif e["user_id"] and e["user_id"] in bad_u:
                bad_s.add(sid)
                why[sid] = "same account as an excluded one"
    return bad_s, why


# ---------------------------------------------------------------- who a logged-in visitor is
# Events often carry no name, so it comes from the account: the local copy first, then Supabase for accounts the copy lacks or has no name for
# (someone who signed up or added a name since the last Refresh).
_people: dict = {}  # user id -> (when looked up, {"name", "phone_no", "email"})
PEOPLE_TTL = 300
_UUID = re.compile(r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")


def _real_name(name) -> str | None:
    n = str(name or "").strip()
    return None if n.lower() in ("", "guest") else n


def _people_for(ids: set) -> dict:
    now = time.monotonic()
    want = [i for i in ids if i not in _people or now - _people[i][0] > PEOPLE_TTL]
    if want:
        found = {}
        try:
            found = {r["id"]: r for r in q("SELECT lower(id) AS id, name, phone_no, email, role FROM raw_users WHERE lower(id) IN (SELECT unnest(?::VARCHAR[]))", [want])}
        except Exception:  # no local copy yet
            pass
        ask = [i for i in want if _UUID.match(i) and not _real_name(found.get(i, {}).get("name"))]
        failed = False
        try:
            for n in range(0, len(ask), 100):
                for r in ReadOnlySupabase().select("users", {"select": "id,name,phone_no,email,role", "id": f"in.({','.join(ask[n:n + 100])})"}, retries=1):
                    found[str(r["id"]).lower()] = r
        except Exception:  # the feed itself still shows: these are asked again next time
            failed = True
        for i in want:
            if i in found or not (failed and i in ask):
                _people[i] = (now, found.get(i, {}))
    return {i: _people[i][1] for i in ids if i in _people}


def name_rows(rows: list[dict]) -> None:
    """Replace "Known user" with the account's name, or like the Sessions page its phone number (then email) when it has no name."""
    unnamed = [r for r in rows if r["who"] == "Known user" and r["user_id"]]
    if not unnamed:
        return
    people = _people_for({r["user_id"] for r in unnamed})
    for r in unnamed:
        u = people.get(r["user_id"], {})
        r["who"] = _real_name(u.get("name")) or re.sub(r"\D", "", str(u.get("phone_no") or ""))[-10:] or u.get("email") or r["who"]


# ---------------------------------------------------------------- building sessions
def _dedupe(evs: list[dict]) -> list[dict]:
    """Drop the same action repeated within 2 seconds on the same page (the tracker often fires twice), like the other pages do."""
    out, last = [], {}
    for e in evs:
        k = (e["name"], e["page"], e["detail"])
        p = last.get(k)
        if p is not None and (e["ts"] - p).total_seconds() < 2:
            continue
        last[k] = e["ts"]
        out.append(e)
    return out


def _source(first: dict) -> str:
    link = first["page"]
    qs = {k: v[0] for k, v in parse_qs(urlparse(link).query).items()} if link.startswith("http") else {}
    src = (qs.get("utm_source") or "").lower()
    if src in ("ig",):
        src = "instagram"
    elif src == "fb":
        src = "facebook"
    if src:
        return f"{src} / {(qs.get('utm_medium') or '').lower() or '-'}"
    if "gclid" in qs:
        return "google / cpc"
    if "fbclid" in qs:
        return "facebook / paid_social"
    ref = _host(first["referrer"]) if first["referrer"].startswith("http") else ""
    return ref.removeprefix("www.") if ref and "roopsee" not in ref else "direct"


def _channel(first: dict) -> str:
    """Approximate the Sessions channel from the live arrival URL and referrer."""
    link = first["page"]
    qs = {k: v[0].lower() for k, v in parse_qs(urlparse(link).query).items()} if link.startswith("http") else {}
    src, medium = qs.get("utm_source", "").lower(), qs.get("utm_medium", "").lower()
    src = {"ig": "instagram", "fb": "facebook"}.get(src, src)
    if src == "mygate": return "MyGate Partner"
    if src == "google" and (qs.get("gclid") or medium in ("cpc", "ppc", "paid")): return "Paid Google"
    if src in ("instagram", "facebook") and (qs.get("fbclid") or medium.startswith("paid") or medium == "cpc"): return "Paid Meta"
    if qs.get("gclid"): return "Paid Google"
    if qs.get("fbclid"): return "Paid Meta"
    if medium == "paid_partner": return "Paid Partner"
    if src in ("instagram", "facebook", "youtube", "threads", "whatsapp"): return "Organic Social"
    if src == "google": return "Organic Search"
    raw_source = _source(first)
    if raw_source == "direct": return "Direct"
    if raw_source.startswith("google /"): return "Paid Google"
    if raw_source.startswith(("facebook /", "instagram /")) and "paid" in raw_source: return "Paid Meta"
    return "Referral"


def _device(first: dict) -> str:
    if first["page"].startswith("Android app:"):
        return "App"
    return {"mobile": "Mobile web", "desktop": "Desktop web", "tablet": "Tablet web"}.get(str(first["device"] or "").lower(), "Unknown")


# ---------------------------------------------------------------- which campaign / ad set / ad a visit came from
_dims_cache = {"at": 0.0, "d": None}
DIMS_TTL = 300  # the Meta lists only change when the dashboard is refreshed


def _norm(x) -> str:
    """A name made comparable, like the Sessions page does: '|' typed as the letter I, spaces collapsed, lower case."""
    return re.sub(r" {2,}", " ", str(x or "").replace("|", "I")).strip().lower()


def _dims() -> dict:
    """The Meta ads / ad sets / campaigns from the local copy (the same lists the Sessions page names ads with). Empty when there is none yet."""
    if _dims_cache["d"] is not None and time.monotonic() - _dims_cache["at"] < DIMS_TTL:
        return _dims_cache["d"]
    d = {"ads": {}, "adsets": {}, "camps": {}}
    try:
        d["ads"] = {r["ad_id"]: r for r in q("SELECT ad_id, name, adset_id, campaign_id, coalesce(spend, 0) AS spend FROM meta_ad_dim")}
        d["adsets"] = {r["adset_id"]: r for r in q("SELECT adset_id, name, campaign_id FROM meta_adset_dim")}
        d["camps"] = campaign_names(q)
    except Exception:  # no analytics tables yet: the raw values from the link are shown instead
        pass
    d["ads_by_name"] = {}
    for a in d["ads"].values():
        d["ads_by_name"].setdefault(_norm(a["name"]), []).append(a)
    d["adsets_by_name"] = {}
    for a in d["adsets"].values():
        d["adsets_by_name"].setdefault(_norm(a["name"]), []).append(a)
    _dims_cache.update(at=time.monotonic(), d=d)
    return d


def attribution(content: str | None, term: str | None, campaign: str | None, dims: dict | None = None) -> dict:
    """Campaign, ad set and ad names for a visit. The link carries the ad in utm_content and the ad set in utm_term, each as a Meta id or a typed name,
    and the campaign in utm_campaign (an id or a name). Same idea as the Sessions page: an exact id wins, then a name that only one ad has, then the ad
    that fits the ad set and has spent the most. What the link said is kept when Meta has no match."""
    d = dims or _dims()
    ad = None
    match = "none" if not content else "unmatched"
    if content:
        ad = d["ads"].get(content)
        if ad:
            match = "id"
        if ad is None:
            cands = d["ads_by_name"].get(_norm(content), [])
            match = "name" if len(cands) == 1 else "probable" if len(cands) > 1 else "unmatched"
            if len(cands) > 1 and term:
                ts = d["adsets"].get(term) or next(iter(d["adsets_by_name"].get(_norm(term), [])), None)
                fit = [a for a in cands if ts and a["adset_id"] == ts["adset_id"]] or cands
                cands = fit
            ad = max(cands, key=lambda a: a["spend"]) if cands else None
    adset = d["adsets"].get(ad["adset_id"]) if ad else None
    if adset is None and term:
        adset = d["adsets"].get(term) or next(iter(d["adsets_by_name"].get(_norm(term), [])), None)
    camp_id = (ad or {}).get("campaign_id") or (adset or {}).get("campaign_id")
    camp = d["camps"].get(camp_id) if camp_id else None
    if camp is None and campaign:
        camp = d["camps"].get(campaign) or campaign
    return {"campaign": camp, "campaign_id": camp_id or campaign, "adset": (adset or {}).get("name") or term, "adset_id": (adset or {}).get("adset_id"),
            "ad": (ad or {}).get("name") or content, "ad_id": (ad or {}).get("ad_id"), "ad_match": match}


def _utm(evs: list[dict]) -> tuple:
    """utm_content, utm_term, utm_campaign from the first link in the visit that has them."""
    out = {}
    for e in evs:
        if e["page"].startswith("http"):
            qs = parse_qs(urlparse(e["page"]).query)
            for k in ("utm_content", "utm_term", "utm_campaign"):
                if k not in out and qs.get(k):
                    out[k] = qs[k][0]
    return out.get("utm_content"), out.get("utm_term"), out.get("utm_campaign")


# ---------------------------------------------------------------- the Prices column
CAT_TTL = 300  # the product catalogue only changes on Refresh
_cat_cache = {"at": -1e9, "cat": None}
_prod_memo: dict = {}  # visit -> (its product events' signature, its products): a visit is matched again only when it has a new product event


def _catalogue():
    """The catalogue the price pop-up matches events against, read at most every 5 minutes (every minute while there is none). None when there is none yet."""
    now = time.monotonic()
    if now - _cat_cache["at"] >= (CAT_TTL if _cat_cache["cat"] else 60):
        from .price_shoppers import _catalogue_or_none  # here, not at the top: that module registers routes and reads the local copy
        try:
            cat = _catalogue_or_none()
        except Exception:  # no local copy yet
            cat = None
        _cat_cache.update(at=now, cat=cat if cat and cat.rows else None)
        _prod_memo.clear()
    return _cat_cache["cat"]


def _attach_products(rows: list[dict], product_events: dict) -> None:
    """Adds `products` to each visit row, like the Sessions page's Prices column: the catalogue products of its views, carts, wishlist and orders.
    The page never fails because of this: with no catalogue, or an error, the lists are empty."""
    for r in rows:
        r["products"] = []
    try:
        cat = _catalogue()
        todo = {}
        for r in rows:
            sid, pe = r["session_id"], product_events.get(r["session_id"])
            if not pe or not cat:
                continue
            sig = (len(pe), pe[-1]["id"])
            hit = _prod_memo.get(sid)
            if hit and hit[0] == sig:
                r["products"] = hit[1]
            else:
                todo[sid] = (sig, pe)
        if todo:
            from .price_shoppers import best_products
            raw, by_session = {}, {}
            for sid, (_, pe) in todo.items():
                by_session[sid] = [{"id": e["id"], "at": e["ts"].astimezone(IST).isoformat(), "event_name": e["name"], "event_key": event_key(e["name"]), "path": _path(e["page"]),
                                    "product_name": e["prod"]["product_name"], "order_id": e["prod"]["order_id"]} for e in pe]
                raw.update({e["id"]: {"x": e["prod"]["x"]} for e in pe})
            got = best_products(by_session, raw, cat)
            by_id = {r["session_id"]: r for r in rows}
            for sid, (sig, _) in todo.items():
                _prod_memo[sid] = (sig, got.get(sid, []))
                by_id[sid]["products"] = got.get(sid, [])
    except Exception:
        for r in rows:
            r["products"] = []


def build_sessions(events: list[dict], now: datetime, include_excluded: bool = False) -> dict:
    by: dict[str, list[dict]] = {}
    for e in sorted(events, key=lambda x: (x["ts"], x["id"])):
        by.setdefault(e["session"], []).append(e)
    rules = _rules()
    warnings = []
    if _rules_fault["msg"]:
        warnings.append(f"The exclusion list could not be read ({_rules_fault['msg']}). The built-in default rules are used until it can be.")
    people = {}
    if _needs_account(rules):
        ids = {e["user_id"] for e in events if e["user_id"]}
        people = _people_for(ids) if ids else {}
        if len(people) < len(ids):
            warnings.append(f"Could not look up {len(ids) - len(people)} accounts, so staff, email and phone rules may miss some sessions for now.")
    bad, why = _excluded(events, rules, people, _earlier())
    rows, hidden = [], 0
    per_minute = Counter()  # sessions started in each minute of the day (India time), for the graph: also those past MAX_SESSIONS
    dims = _dims()
    k = {"sessions": 0, "live": 0, "events": 0, "carts": 0, "checkouts": 0, "orders": 0, "people": 0}
    people = set()
    product_events: dict[str, list[dict]] = {}
    for sid, raw in by.items():
        is_bad = sid in bad
        if not is_bad:
            hit = _attribution_hit(raw, rules)
            if hit:
                is_bad = True
                why[sid] = hit
        if is_bad and not include_excluded:
            hidden += 1
            continue
        evs = _dedupe(raw)
        first, last = evs[0], evs[-1]
        keys = {event_key(e["name"]) for e in evs} - {None}
        stage = max([_STAGE.get(x, 0) for x in keys] or [0])
        pages = [e for e in evs if _is_pageview(e["name"])]
        cur = (pages[-1] if pages else last)["page"]
        ident = next((e for e in evs if e["user_name"] or e["user_id"]), None)
        pins = next((e["pincode"] for e in evs if e.get("pincode")), None) or next((m.group(0) for e in evs if e["detail"] and (m := re.search(r"(?<!\d)\d{6}(?!\d)", e["detail"]))), None)
        age = (now - last["ts"]).total_seconds()
        active_s = sum(g for g in ((b["ts"] - a["ts"]).total_seconds() for a, b in zip(evs, evs[1:])) if g <= 1800)
        loc = ", ".join(x for x in (first["city"], first["region"]) if x)
        rows.append({
            "session_id": sid, "started_at": first["ts"].isoformat(), "last_at": last["ts"].isoformat(), "age_s": round(age), "live": age <= LIVE_S,
            "events": len(evs), "duration_s": round(active_s), "who": (ident["user_name"] if ident and ident["user_name"] else None) or ("Known user" if ident else "Visitor"),
            "known": bool(ident), "user_id": next((e["user_id"] for e in evs if e["user_id"]), None), "entry": _path(first["page"]), "current": _path(cur), "last_event": last["name"], "device": _device(first),
            "visitor_id": next((e["visitor"] for e in evs if e["visitor"]), None), "ip": next((e["ip"] for e in evs if e["ip"]), None),
            "country": next((e["country"] for e in evs if e["country"]), None),
            "place": loc or first["country"] or "", "source": _source(first), "channel": _channel(first), "stage": stage, "stage_name": STAGES[stage],
            "product_view": "product_view" in keys, "cart": "add_to_cart" in keys, "checkout": "checkout_view" in keys, "ordered": "order_placed" in keys,
            "saved_address": any(e["name"] in ("address_saved", "selected_saved_address") for e in evs),
            "pay": "pay_started" in keys, "login": "login" in keys or any(e["user_id"] for e in evs), "login_now": "login" in keys, "quiz": "quiz_completed" in keys,
            "search": "search" in keys, "roop": any(e["name"] == "assistant_opened" for e in evs), "roop_asked": any(e["name"] == "assistant_message_sent" for e in evs), "address": "address" in keys,
            "location": bool(pins), "pincode": pins, "city": first["city"], "region": first["region"],
            "delivery_city": next((e.get("delivery_city") for e in evs if e.get("delivery_city")), None),
            "delivery_state": next((e.get("delivery_state") for e in evs if e.get("delivery_state")), None),
            "landing": _path(first["page"]),
            "is_excluded": is_bad, "excluded_why": why.get(sid), **attribution(*_utm(evs), dims=dims),
        })
        product_events[sid] = [e for e in evs if e.get("prod")]
        began = first["ts"].astimezone(IST)
        per_minute[began.hour * 60 + began.minute] += 1
        if not is_bad:
            k["sessions"] += 1
            k["live"] += age <= LIVE_S
            k["events"] += len(evs)
            k["carts"] += "add_to_cart" in keys
            k["checkouts"] += "checkout_view" in keys
            k["orders"] += "order_placed" in keys
            people.add(first["visitor"] or sid)
    k["people"] = len(people)
    rows.sort(key=lambda r: r["last_at"], reverse=True)
    kept = rows[:MAX_SESSIONS]
    _attach_products(kept, product_events)
    return {"kpis": k, "hidden_sessions": hidden, "total": len(rows), "per_minute": dict(per_minute), "warnings": warnings, "sessions": kept}


# ---------------------------------------------------------------- API
@app.get("/api/realtime")
def realtime(include_excluded: bool = False, refresh_now: bool = False, date: str | None = None):
    """date = YYYY-MM-DD (India time) for an earlier day; left out (or today's date) for today, live."""
    day = _parse_day(date)
    st = refresh(force=refresh_now) if day is None else past_day(day, force=refresh_now)
    now = datetime.now(timezone.utc)
    with _lock:
        events = list(st["events"].values())
        as_of, err = st["as_of"], st["error"]
        source = "live" if day is None else st.get("source", "supabase")
    # nothing is "live" on an earlier day, also in the first minutes after its midnight
    seen_at = now if day is None else max(now, _bounds(day)[1] + timedelta(seconds=LIVE_S + 1))
    out = build_sessions(events, seen_at, include_excluded)
    name_rows(out["sessions"])
    return {"day": str(day or _day_start().date()), "today": day is None, "as_of": as_of.isoformat() if as_of else None, "feed_error": err, "source": source,
            "live_window_s": LIVE_S, "stages": STAGES, "server_now": now.isoformat(), **out}


def _page_type(path: str) -> str:
    """The page groups used on the Sessions page (a port of page_type in transform.py)."""
    if path.startswith("/admin"):
        return "admin"
    if path == "/":
        return "home"
    for prefix, kind in (("/products/", "product"), ("/products", "shop"), ("/shop-products", "shop"), ("/skin-quiz", "quiz"), ("/checkout", "checkout"),
                         ("/order-confirm", "order_confirm"), ("/login", "login"), ("/quickfix", "quickfix"), ("/festive", "festive"), ("/makeup", "makeup"),
                         ("/tracking", "tracking"), ("/my-looks", "my_looks")):
        if path.startswith(prefix):
            return kind
    return "other"


_CART_STEPS = ("add_to_cart", "view_cart", "checkout_view", "pay_started", "order_placed")


def session_events(rows: list[dict], session_id: str | None = None) -> list[dict]:
    """One session's raw event_log rows as the event list the Sessions page shows (same fields, oldest first), repeats within 2 seconds removed."""
    pairs = sorted(((_slim_event(r), r) for r in rows), key=lambda p: (p[0]["ts"], p[0]["id"]))
    keep = {e["id"] for e in _dedupe([e for e, _ in pairs])}
    out, texts = [], {}  # texts: event id -> its payload, for the product matcher
    for e, r in pairs:
        if e["id"] not in keep:
            continue
        x = r.get("extra_data")
        x = x if isinstance(x, str) else (json.dumps(x, ensure_ascii=False) if x is not None else None)
        flat = flat_payload(x, r.get("value"))
        texts[e["id"]] = {"x": x}
        key = event_key(e["name"])
        path = _path(e["page"])
        score, note = match_score(flat)
        amount = flat.get("cartTotal") or flat.get("grand_total")
        out.append({"id": e["id"], "at": e["ts"].astimezone(IST).isoformat(), "event_name": e["name"], "event_key": key, "page_type": _page_type(path), "path": path,
                    "product_name": flat.get("productName") or flat.get("item_name"), "brand": flat.get("brand") or flat.get("item_brand"),
                    "amount": amount, "search_term": flat.get("search_term"), "city_n": e["city"], "ip": e["ip"], "order_id": flat.get("order_id"),
                    "details": _event_details(r.get("value"), x, key in _CART_STEPS), "raw": _raw_record({**{k: v for k, v in r.items() if k != "extra_data"}, "x": x}),
                    "score": score, "score_note": note, "params": event_params(flat)})
    try:  # the products behind views, carts, wishlist and orders: the Compare prices buttons
        cat = _catalogue()
        if cat and out:
            from .price_shoppers import tag_events
            tag_events(session_id or pairs[0][0]["session"], out, texts, cat)
    except Exception:
        pass
    return out


def _parse_after(text: str | None) -> datetime | None:
    """The timestamp the popup already has events up to (a "+" in an offset can arrive as a space). Unreadable means: send everything."""
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.strip().replace(" ", "+")).astimezone(timezone.utc)
    except ValueError:
        return None


@app.get("/api/realtime/session")
def realtime_session(session_id: str, date: str | None = None, after: str | None = None):
    """One session's events, in the same shape as the Sessions page. Read straight from Supabase for this one session, so the page keeps no payloads in memory.
    For an earlier date only that day's events are returned, to match the row that was clicked.
    after = the time of the newest event the pop-up already shows (today only): only events from OVERLAP before it are read, so a pop-up that is kept
    open can ask again every few seconds cheaply. The page merges them by event id."""
    day = _parse_day(date)
    st = refresh() if day is None else past_day(day)
    with _lock:
        known = any(e["session"] == session_id for e in st["events"].values())
    missing = "No events for this session on that day"
    if not known:
        raise HTTPException(404, missing)
    since = _parse_after(after) if day is None else None
    sb = ReadOnlySupabase()  # always Supabase, also for a day listed from the local copy: one session is quick (~0.5 s) and its raw data view should show the full payload, which the local copy trims
    query = {"select": "*", "order": "created_at.asc,id.asc", "limit": 3000}
    if day is not None:
        query["created_at"] = _between(*_bounds(day))
    elif since is not None:
        query["created_at"] = _between(since - OVERLAP, None)
    rows = sb.select("event_log", {**query, "session_id": f"eq.{session_id}"})
    if not rows:  # the session id lives only in the payload for these events
        try:
            rows = sb.select("event_log", {**query, "extra_data->>sessionId": f"eq.{session_id}"})
        except Exception:
            rows = []
    if not rows and since is None:
        raise HTTPException(404, missing)
    return {"session_id": session_id, "incremental": since is not None, "events": session_events(rows, session_id)}
