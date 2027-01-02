"""The filters of the Users tab, beyond date, search and the older one-click presets. The screen sends them as one JSON object:

  {"has": ["quiz_done", "label:app_user"], "lacks": ["order"], "match": "all" | "any",     (the Any / Did / Did not switches)
   "account": ["registered" | "anonymous"], "lastseen": ["week" | "month" | "older"], "visits": ["once" | "returned"], "event": "add_to_cart, ...",
   "quiz": ["completed"], "segment": [...], "interest": ["makeup_user"], "price": [...], "concern": [...], "behaviour": [...],
   "channel": [...], "campaign": [...], "placement": [...], "state": [...], "city": [...], "device": ["Mobile", "app"],
   "gender": [...], "skin": [...], "age": [...], "pincode": "4000", "sessions": {"min": 2}, "carts": {...}, "checkouts": {...},
   "orders": {...}, "revenue": {...}, "first_seen": {"from": "2026-11-01"}, "last_seen": {"to": "2026-11-30"}}

Within one list filter any of the chosen values matches; different filters must all match ("match": "any" makes one of the "has" switches
enough). Everything is about a person's whole history. "lastseen" counts back from the latest day of data and replaces the report dates.
Names and values are checked here, and values only ever reach the database as parameters. The conditions use users_360 columns without a table name.
"""
import json
from datetime import date

from fastapi import HTTPException

from . import deeper_defs as D
from .core import q
from .visit_flags import RETURN_BUCKETS

UNKNOWN = "__none"
# filter -> users_360 column; "Not known" (__none) matches an empty value
COLUMNS = {"segment": "segment", "channel": "first_channel", "campaign": "first_campaign", "state": "state", "city": "city", "gender": "gender", "skin": "skin_type", "age": "age_bucket"}
# filter -> the label groups of the Audiences tab it offers (the quiz labels have their own filter)
LABEL_GROUPS = {"interest": ("Interest",), "price": ("Price range",), "concern": ("Skin concern (quiz)",), "behaviour": ("Discounts", "Discovery")}
QUIZ_LABELS = ("quiz_taker", "quiz_dropped")
RANGES = {"sessions": "sessions", "carts": "cart_sessions", "checkouts": "checkout_sessions", "orders": "orders", "revenue": "revenue"}
DATES = {"first_seen": "timezone('Asia/Kolkata', first_seen)::DATE", "last_seen": "timezone('Asia/Kolkata', last_seen)::DATE"}
QUIZ = ("completed", "unfinished", "never")
APP = "app"
CAME_BACK = {key: label for key, label, _ in RETURN_BUCKETS}
ACCOUNT = {"registered": "coalesce(is_registered, false)", "anonymous": "NOT coalesce(is_registered, false)"}
VISITS = {"once": "coalesce(sessions, 0) <= 1", "returned": "coalesce(sessions, 0) >= 2"}
LAST_SEEN = {"week": "<= 7", "month": "BETWEEN 8 AND 30", "older": "> 30"}  # days before the latest day of data
# the switches answered by users_360 itself
COLUMN_FLAGS = {"product": "coalesce(product_sessions, 0) > 0", "cart": "coalesce(cart_sessions, 0) > 0", "checkout": "coalesce(checkout_sessions, 0) > 0",
                "order": "coalesce(orders, 0) > 0", "quiz_done": "coalesce(quiz_sessions, 0) > 0", "phone": "nullif(phone10, '') IS NOT NULL",
                "pincode": "delivery_pincode IS NOT NULL", "address": "coalesce(has_saved_address, false)"}
# the switches that need the person's visits: flag -> (table it needs besides sessions, condition on s / j)
VISIT_FLAGS = {"pay": (None, "s.f_pay"), "search": (None, "s.f_search"), "roop": ("journey_sessions", "j.chat_opened"), "roop_asked": ("journey_sessions", "j.chat_asked"),
               **{k: ("session_flags", f"j.f_{k}") for k in ("blog", "blog_done", "returning", "after_delivery", "tracking", "tracking_link", "oos")}}
LABEL_FLAGS = tuple(key for _, key, *_ in D.LABELS if key not in QUIZ_LABELS)  # "label:<key>": the person carries that Audiences label
# the quick views: each sets exactly these filters and leaves the others alone
VIEW_KEYS = ("has", "lacks", "match", "segment", "account", "lastseen")
VIEWS = [
    ("everyone", "Everyone", {}),
    ("cart_abandoners", "Cart abandoners", {"has": ["cart"], "lacks": ["order"]}),
    ("checkout_abandoners", "Checkout abandoners", {"has": ["checkout"], "lacks": ["order"]}),
    ("quiz_no_cart", "Quiz done, no cart", {"segment": ["Quiz done, no cart"]}),
    ("warm", "Warm and reachable", {"has": ["quiz_done", "phone"], "lacks": ["order"]}),
    ("checkout_reachable", "Abandoned checkout, reachable", {"segment": ["Abandoned checkout"], "has": ["phone"]}),
    ("quiz_unfinished", "Quiz not finished", {"has": ["quiz_start"], "lacks": ["quiz_done"]}),
    ("buyers", "Buyers", {"has": ["order"]}),
    ("quiet_buyers", "Gone quiet buyers", {"has": ["order"], "lastseen": ["older"]}),
    ("registered", "Logged in", {"account": ["registered"]}),
    ("reachable", "Reachable by phone", {"has": ["phone"]}),
    ("has_pincode", "Has a delivery pincode", {"has": ["pincode"]}),
    ("saved_address", "Saved an address", {"has": ["address"]}),
]


def have(table: str) -> bool:
    return bool(q("SELECT 1 FROM information_schema.tables WHERE table_name = ?", [table]))


def parse(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        got = json.loads(raw)
        assert isinstance(got, dict)
    except (ValueError, AssertionError):
        raise HTTPException(400, "filters must be a JSON object")
    known = {"quiz", "device", "pincode", "placement", "has", "lacks", "match", "account", "visits", "cameback", "lastseen", "event", *COLUMNS, *LABEL_GROUPS, *RANGES, *DATES}
    bad = sorted(set(got) - known)
    if bad:
        raise HTTPException(400, f"unknown filter: {', '.join(bad)}")
    return {k: v for k, v in got.items() if v not in (None, "", [], {})}


def _list(name: str, v) -> list[str]:
    if not isinstance(v, list) or not all(isinstance(x, str) for x in v) or len(v) > 500:
        raise HTTPException(400, f"{name} must be a list of values")
    return v


def _marks(values) -> str:
    return ", ".join("?" * len(values))


def _quiz_dropped() -> str:
    return "person_key IN (SELECT person_key FROM user_labels WHERE label_key = 'quiz_dropped')" if have("user_labels") else "FALSE"


def quiz_condition(state: str) -> str:
    done = "coalesce(quiz_sessions, 0) > 0"
    if state == "completed":
        return done
    if state == "unfinished":
        return f"NOT {done} AND {_quiz_dropped()}"
    return f"NOT {done} AND NOT {_quiz_dropped()}"


def _visitors(condition: str, include_excluded: bool, join: str = "") -> str:
    hidden = "" if include_excluded else " AND NOT s.is_excluded"
    return f"person_key IN (SELECT coalesce(s.user_id, s.visitor_key) FROM sessions s {join} WHERE ({condition}){hidden} AND coalesce(s.user_id, s.visitor_key) IS NOT NULL)"


def flag(name: str, include_excluded: bool = False) -> tuple[str, list]:
    """The condition of one switch ("did this" / "is this"), never NULL so that "did not" is its exact opposite."""
    if name in COLUMN_FLAGS:
        return COLUMN_FLAGS[name], []
    if name == "quiz_start":
        return f"({COLUMN_FLAGS['quiz_done']} OR {_quiz_dropped()})", []
    if name in VISIT_FLAGS:
        table, condition = VISIT_FLAGS[name]
        if not have("sessions") or (table and not have(table)):
            return "FALSE", []
        return _visitors(condition, include_excluded, f"JOIN {table} j USING (session_id)" if table else ""), []
    if name.startswith("label:") and name[6:] in LABEL_FLAGS:
        if not have("user_labels"):
            return "FALSE", []
        return "person_key IN (SELECT person_key FROM user_labels WHERE label_key = ?)", [name[6:]]
    raise HTTPException(400, f"unknown switch: {name}")


def last_seen_condition(which: str) -> str:
    latest = "(SELECT max(date_ist) FROM sessions)" if have("sessions") else "current_date"
    return f"date_diff('day', timezone('Asia/Kolkata', last_seen)::DATE, {latest}) {LAST_SEEN[which]}"


def _chosen(name: str, v, known: dict) -> list[str]:
    values = _list(name, v)
    if not values or any(x not in known for x in values):
        raise HTTPException(400, f"{name} must be of {list(known)}")
    return values


def label_keys(group: str) -> list[str]:
    """The labels a label filter offers (skin concerns come from the quiz answers, so they are read from the data)."""
    if group == "concern":
        return [r["label_key"] for r in q("SELECT DISTINCT label_key FROM user_labels WHERE label_key LIKE 'concern:%' ORDER BY 1")] if have("user_labels") else []
    return [key for g, key, *_ in D.LABELS if g in LABEL_GROUPS[group] and key not in QUIZ_LABELS]


def label_title(key: str) -> str:
    if key.startswith("concern:"):
        return key.split(":", 1)[1]
    return next((title for _, k, title, *_ in D.LABELS if k == key), key)


def conditions(filters: dict, include_excluded: bool = False) -> tuple[str, list]:
    """SQL to add to a WHERE over users_360 (starting with AND, or empty), with its parameters."""
    out, args = [], []
    match = filters.get("match", "all")
    if match not in ("all", "any"):
        raise HTTPException(400, "match must be all or any")
    for name, v in filters.items():
        if name == "match":
            continue
        if name in ("has", "lacks"):
            got = [flag(x, include_excluded) for x in _list(name, v)]
            if name == "has":
                out.append((" OR " if match == "any" else " AND ").join(f"({sql})" for sql, _ in got))
            else:
                out.append(" AND ".join(f"NOT ({sql})" for sql, _ in got))
            args += [a for _, more in got for a in more]
        elif name == "account":
            out.append(" OR ".join(ACCOUNT[x] for x in _chosen(name, v, ACCOUNT)))
        elif name == "visits":
            out.append(" OR ".join(VISITS[x] for x in _chosen(name, v, VISITS)))
        elif name == "cameback":
            values = _chosen(name, v, CAME_BACK)
            if not have("user_returns"):
                out.append("FALSE")
                continue
            out.append(f"person_key IN (SELECT person_key FROM user_returns WHERE bucket IN ({_marks(values)}))")
            args += values
        elif name == "lastseen":
            out.append(" OR ".join(last_seen_condition(x) for x in _chosen(name, v, LAST_SEEN)))
        elif name == "event":
            names = [e.strip().lower().replace(" ", "_") for e in str(v).split(",") if e.strip()][:20]
            if not names:
                continue
            if not have("session_events") or not have("sessions"):
                out.append("FALSE")
                continue
            like = " OR ".join(["e.event_name LIKE ?"] * len(names))
            out.append(_visitors(like, include_excluded, "JOIN session_events e USING (session_id)"))
            args += [f"%{e}%" for e in names]
        elif name == "quiz":
            picked = [x for x in _list(name, v) if x in QUIZ]
            if not picked:
                raise HTTPException(400, f"quiz must be one of {list(QUIZ)}")
            out.append(" OR ".join(f"({quiz_condition(x)})" for x in picked))
        elif name in COLUMNS:
            values = _list(name, v)
            real = [x for x in values if x != UNKNOWN]
            parts = ([f"{COLUMNS[name]} IN ({_marks(real)})"] if real else []) + ([f"nullif({COLUMNS[name]}, '') IS NULL"] if UNKNOWN in values else [])
            out.append(" OR ".join(parts))
            args += real
        elif name in LABEL_GROUPS:
            values = _list(name, v)
            if not have("user_labels"):
                out.append("FALSE")
                continue
            out.append(f"person_key IN (SELECT person_key FROM user_labels WHERE label_key IN ({_marks(values)}))")
            args += values
        elif name == "placement":
            values = _list(name, v)
            if not have("session_ads"):
                out.append("FALSE")
                continue
            hidden = "" if include_excluded else " AND NOT s.is_excluded"
            out.append(f"person_key IN (SELECT coalesce(s.user_id, s.visitor_key) FROM sessions s JOIN session_ads a USING (session_id) WHERE a.placement IN ({_marks(values)}){hidden})")
            args += values
        elif name == "device":
            values = _list(name, v)
            real = [x for x in values if x not in (APP, UNKNOWN)]
            parts = ([f"device IN ({_marks(real)})"] if real else []) + (["coalesce(uses_app, false)"] if APP in values else []) + (["device IS NULL"] if UNKNOWN in values else [])
            out.append(" OR ".join(parts))
            args += real
        elif name == "pincode":
            digits = str(v).strip()
            if not digits.isdigit() or len(digits) > 6:
                raise HTTPException(400, "pincode must be up to 6 digits")
            out.append("delivery_pincode LIKE ?")
            args.append(f"{digits}%")
        else:
            ranged = name in RANGES
            ends = (("min", ">="), ("max", "<=")) if ranged else (("from", ">="), ("to", "<="))
            if not isinstance(v, dict) or set(v) - {e for e, _ in ends}:
                raise HTTPException(400, f"{name} must have {' and / or '.join(e for e, _ in ends)}")
            for end, op in ends:
                if v.get(end) in (None, ""):
                    continue
                try:
                    value = float(v[end]) if ranged else date.fromisoformat(str(v[end])).isoformat()
                except (TypeError, ValueError):
                    raise HTTPException(400, f"{name} {end} is not a {'number' if ranged else 'date'}")
                out.append(f"coalesce({RANGES[name]}, 0) {op} ?" if ranged else f"{DATES[name]} {op} ?")
                args.append(value)
    return "".join(f" AND ({c})" for c in out if c), args
