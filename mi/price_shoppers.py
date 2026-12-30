"""Price vs shoppers (Price intelligence): what visitors did with a product next to the price they saw and what the shops asked then. Read-only.

A "visit-product" is one product in one visit. Its steps:
  viewed    viewed the product, or added it straight from a list (the same rule as the comparison table)
  added     added it to the cart
  checkout  it was in the cart when the visit reached checkout. Checkout events carry no product list, so the cart is worked out:
            adds of the same visit that were not removed again, else adds of the same browser in the 7 days before.
  left      reached checkout with it and the visit placed no valid order at all
Prices: ours = the price on the add-to-cart event, else the price recorded at the last refresh; a shop's = its last reading.
Neither is used when older than FRESH_HOURS before the visit: it is then unknown."""
import bisect
import json
import re
from collections import defaultdict
from datetime import date, datetime, timedelta
from urllib.parse import unquote
from fastapi import HTTPException

from . import core, price_sites as P, prices
from .core import app, q, ratio, sess_where

FRESH_HOURS = 48
CART_MEMORY_DAYS = 7
BANDS = [("cheaper", "We cost less"), ("same", "Same price (within 1%)"), ("up5", "We cost up to 5% more"), ("up15", "We cost 5–15% more"), ("over15", "We cost over 15% more")]
_REMOVE = ("remove_from_cart", "clicked_remove_from_cart")


def band_of(gap):
    if gap is None:
        return None
    return "cheaper" if gap < -0.01 else "same" if gap <= 0.01 else "up5" if gap <= 0.05 else "up15" if gap <= 0.15 else "over15"


def _num(v):
    try:
        return float(str(v).replace(",", ""))
    except (TypeError, ValueError):
        return None


def _payload(x) -> dict:
    try:
        d = json.loads(x) if x else {}
    except ValueError:
        return {}
    if not isinstance(d, dict):
        return {}
    return {**d, **(d["rawBody"] if isinstance(d.get("rawBody"), dict) else {})}


class _Catalogue:
    def __init__(self):
        self.rows = prices.price_catalogue()
        self.by_id = {p["product_id"]: p for p in self.rows}
        self.exact = {(p["name"] or "").strip().lower(): p["product_id"] for p in self.rows}

    def by_name(self, name):
        if not name or str(name).strip().lower() == "product":  # the tracker's placeholder name
            return None
        return prices._product_of(str(name), self.rows, self.exact)

    def of_event(self, e, f) -> list[tuple]:
        """[(product_id, price on the event or None)] an event is about."""
        items = f.get("items")
        if isinstance(items, str):
            try:
                items = json.loads(items)
            except ValueError:
                items = None
        out = []
        for i in items if isinstance(items, list) else []:
            if isinstance(i, dict):
                pid = i.get("item_id") if i.get("item_id") in self.by_id else self.by_name(i.get("item_name"))
                if pid:
                    out.append((pid, _num(i.get("price"))))
        if out:
            return out
        pid = f.get("product_id") or f.get("productId")
        if pid not in self.by_id and e["k"] == "product_view":  # product pages hold the id in their address
            m = re.search(r"/products/([^/?#]+)", e["path"] or "")
            slug = unquote(m.group(1)) if m else ""
            alt = slug.split("--", 1)[1].replace("-", "/").upper() if "--" in slug else None
            pid = slug if slug in self.by_id else alt
        if pid not in self.by_id:
            pid = self.by_name(e["product_name"] or f.get("productName"))
        return [(pid, None)] if pid else []


class _Prices:
    """Recorded prices, looked up "as of" a moment (times are IST, like ts_ist)."""

    def __init__(self):
        self.own, self.shop = defaultdict(list), defaultdict(list)
        if prices._have("price_own"):
            for r in q("SELECT product_id, fetched_at AS t, price FROM price_own WHERE price IS NOT NULL ORDER BY fetched_at"):
                self.own[r["product_id"]].append((r["t"], r["price"]))
        if prices._have("price_snapshots"):
            bad = {(pid, s, u) for (pid, s), m in prices._matches().items() for u in m["rejected"]}  # pages ruled out
            for r in q("SELECT product_id, site, url, fetched_at AS t, price FROM price_snapshots WHERE ok AND price IS NOT NULL ORDER BY fetched_at"):
                if (r["product_id"], r["site"], r["url"]) not in bad:
                    self.shop[(r["product_id"], r["site"])].append((r["t"], r["price"]))

    @staticmethod
    def as_of(series, t):
        i = bisect.bisect_right(series, t, key=lambda x: x[0]) - 1
        return series[i][1] if i >= 0 and t - series[i][0] <= timedelta(hours=FRESH_HOURS) else None

    def at(self, pid, t, seen=None) -> dict:
        source = "add to cart" if seen else None
        if not seen:
            seen = self.as_of(self.own.get(pid, []), t)
            source = "recorded" if seen else None
        shops = {s: v for s in P.SITES if (v := self.as_of(self.shop.get((pid, s), []), t)) is not None}
        cheapest = min(shops, key=shops.get) if shops else None
        return {"price": seen, "price_source": source, "cheapest_site": cheapest, "cheapest_price": shops.get(cheapest),
                "gap": round(seen / shops[cheapest] - 1, 4) if seen and cheapest else None}


def _orders(cat, include_excluded):
    """Valid orders with their catalogue products. Every device: a later purchase counts wherever it was made."""
    ex = "" if include_excluded else " AND NOT o.is_excluded"
    token = core.DEVICE.set(None)
    try:
        rows = q(f"""SELECT o.order_id, o.session_id, o.ts_ist AS t, o.user_id, o.phone10, s.visitor_key, l.product_id, l.product_name
                     FROM orders_clean o LEFT JOIN order_lines l ON l.order_id = o.order_id LEFT JOIN sessions s ON s.session_id = o.session_id
                     WHERE o.is_valid{ex}""")
    finally:
        core.DEVICE.reset(token)
    out = {}
    for r in rows:
        o = out.setdefault(r["order_id"], {"session": r["session_id"], "t": r["t"], "products": set(),
                                           "who": {x for x in (r["user_id"], r["phone10"], r["visitor_key"]) if x}})
        pid = r["product_id"] if r["product_id"] in cat.by_id else cat.exact.get((r["product_name"] or "").strip().lower())
        if pid:
            o["products"].add(pid)
    return out


def build(d_from=None, d_to=None, include_excluded=False) -> dict:
    """The visit-products of the dates, the checkout visits and the orders they are judged by."""
    cat = _Catalogue()
    if not cat.rows or not prices._have("events_clean"):
        return {"cat": cat, "facts": {}, "checkouts": {}, "orders": {}, "prices": None, "lo": d_from, "hi": d_to}
    lo = date.fromisoformat(d_from) if d_from else date(2000, 1, 1)
    hi = date.fromisoformat(d_to) if d_to else date(2999, 12, 31)
    ex = "" if include_excluded else " AND NOT e.is_excluded"
    events = q(f"""SELECT e.session_id AS s, e.visitor_key AS v, e.ts_ist AS t, e.event_key AS k, e.event_name AS n, e.product_name, e.path, r.extra_data::VARCHAR AS x
                   FROM events_clean e JOIN raw_event_log r ON r.id = e.id
                   WHERE NOT e.is_dup AND e.session_id IS NOT NULL AND e.ts_ist::DATE BETWEEN ? AND ?{ex}
                   AND (e.event_key IN ('product_view', 'add_to_cart', 'checkout_view', 'pay_started', 'order_placed', 'payment_failed')
                        OR e.event_name IN ('remove_from_cart', 'clicked_remove_from_cart', 'clicked_cart_clear'))
                   ORDER BY e.ts, e.id""", [lo - timedelta(days=CART_MEMORY_DAYS) if d_from else lo, hi])
    facts, checkouts, cart_log = {}, {}, defaultdict(list)  # cart_log: browser -> [(t, visit, 'add' | 'remove' | 'clear', product, price)]
    for e in events:
        f = _payload(e["x"])
        inside = e["t"].date() >= lo
        if e["k"] in ("checkout_view", "pay_started", "payment_failed", "order_placed"):
            if inside:
                c = checkouts.setdefault(e["s"], {"s": e["s"], "v": e["v"], "at": None, "last": None, "paid": False, "failed": False, "placed": False,
                                                  "cart_total": None, "cart_count": None, "delivery_fee": None, "handling_fee": None, "coupon": None})
                if e["k"] in ("checkout_view", "pay_started"):
                    c["at"] = c["at"] or e["t"]
                    c["last"] = e["t"]
                    c["paid"] = c["paid"] or e["k"] == "pay_started"
                    for key, names in (("cart_total", ("cart_total", "cartTotal")), ("cart_count", ("cart_items",)), ("delivery_fee", ("delivery_fee",)),
                                       ("handling_fee", ("handling_fee",)), ("coupon", ("coupon_discount", "couponDiscount"))):
                        v = next((x for n in names if (x := _num(f.get(n))) is not None), None)
                        if v is not None and (v > 0 or key not in ("cart_total", "cart_count")):
                            c[key] = v
                elif e["k"] == "payment_failed":
                    c["failed"] = True
                else:
                    c["placed"] = True
            continue
        if e["n"] == "clicked_cart_clear":
            cart_log[e["v"]].append((e["t"], e["s"], "clear", None, None))
            continue
        found = cat.of_event(e, f)
        if e["n"] in _REMOVE:
            cart_log[e["v"]] += [(e["t"], e["s"], "remove", pid, None) for pid, _ in found]
            continue
        for pid, price in found:
            if e["k"] == "add_to_cart":
                cart_log[e["v"]].append((e["t"], e["s"], "add", pid, price))
            if not inside:
                continue
            x = facts.setdefault((e["s"], pid), {"s": e["s"], "v": e["v"], "pid": pid, "viewed": e["t"], "added": None, "price": None, "checkout": None, "from": None})
            if e["k"] == "add_to_cart":
                x["added"] = x["added"] or e["t"]
                x["price"] = price or x["price"]
    checkouts = {s: c for s, c in checkouts.items() if c["at"]}  # a visit with only a payment result or a success page never showed checkout
    for s, c in checkouts.items():
        log = [a for a in cart_log.get(c["v"], []) if c["last"] - timedelta(days=CART_MEMORY_DAYS) <= a[0] <= c["last"]]
        cart, source = _cart([a for a in log if a[1] == s]), "this visit"
        if not cart and not any(a[1] == s and a[2] == "add" for a in log):
            cart, source = _cart(log), "earlier visit"
        c["products"], c["source"] = sorted(cart), source if cart else None
        for pid, (added_at, price) in cart.items():
            x = facts.setdefault((s, pid), {"s": s, "v": c["v"], "pid": pid, "viewed": None, "added": None, "price": None, "checkout": None, "from": None})
            x["checkout"], x["from"] = c["at"], source
            x["price"] = x["price"] or price
    orders = _orders(cat, include_excluded)
    return {"cat": cat, "facts": facts, "checkouts": checkouts, "orders": orders, "prices": _Prices(), "lo": d_from, "hi": d_to}


def _cart(log) -> dict:
    """What a list of cart actions (oldest first) leaves in the cart: product -> (when added, price on the add)."""
    cart = {}
    for t, _, what, pid, price in log:
        if what == "add":
            cart[pid] = (t, price or cart.get(pid, (None, None))[1])
        elif what == "remove":
            cart.pop(pid, None)
        else:
            cart.clear()
    return cart


def _outcomes(b):
    """Marks every visit-product ordered / left / bought later."""
    in_visit, by_who = defaultdict(set), defaultdict(list)
    for o in b["orders"].values():
        if o["session"]:
            in_visit[o["session"]] |= o["products"] or {None}
        for w in o["who"]:
            by_who[w].append(o)
    people = _people([c["s"] for c in b["checkouts"].values()])
    for x in b["facts"].values():
        got = in_visit.get(x["s"], set())
        x["ordered"] = x["pid"] in got
        x["left"] = bool(x["checkout"]) and not got and not b["checkouts"][x["s"]]["placed"]
        x["bought_later"] = None
        if x["left"]:
            s = people.get(x["s"], {})
            keys = {k for k in (x["v"], s.get("user_id"), s.get("phone10")) if k}
            later = [o["t"] for k in keys for o in by_who.get(k, []) if o["t"] > x["checkout"] and x["pid"] in o["products"]]
            x["bought_later"] = min(later) if later else None
    return people


def _people(session_ids) -> dict:
    out = {}
    for i in range(0, len(session_ids), 500):
        part = session_ids[i:i + 500]
        for r in q(f"""SELECT s.session_id, s.started_at, s.user_id, s.phone10, u.name FROM sessions s
                       LEFT JOIN users_360 u ON u.person_key = coalesce(s.user_id, s.visitor_key)
                       WHERE s.session_id IN ({','.join('?' * len(part))})""", part):
            out[r["session_id"]] = r
    return out


def _stage(x):
    return "ordered" if x["ordered"] else "left" if x["left"] else "checkout" if x["checkout"] else "added" if x["added"] else "viewed"


def _visit(b, x, people) -> dict:
    """One visit-product as a table row."""
    p = b["cat"].by_id[x["pid"]]
    when = x["checkout"] or x["added"] or x["viewed"]
    c = b["checkouts"].get(x["s"]) if x["checkout"] else None
    s = people.get(x["s"], {})
    seen = b["prices"].at(x["pid"], when, x["price"])
    cart = None
    if c:
        n = c["cart_count"]
        cart = "earlier visit" if x["from"] == "earlier visit" else "not checked" if not n else "complete" if len(c["products"]) >= n else "may be missing items"
    now = p["price"]
    return {"session_id": x["s"], "at": when, "day": str(when.date()), "started_at": s.get("started_at"), "name": s.get("name"), "phone10": s.get("phone10"),
            "product_id": x["pid"], "product": p["name"], "brand": p["brand"], "stage": _stage(x), "added": bool(x["added"]), "checkout": bool(x["checkout"]),
            **seen, "price_now": now,
            "now_cheaper_by": round(seen["price"] - now, 2) if x["left"] and not x["bought_later"] and seen["price"] and now and seen["price"] - now > 1 else None,
            "cart": cart, "cart_products": len(c["products"]) if c else None, "cart_total": c["cart_total"] if c else None,
            "delivery_fee": c["delivery_fee"] if c else None, "handling_fee": c["handling_fee"] if c else None, "coupon": c["coupon"] if c else None,
            "payment": ("failed" if c["failed"] else "started" if c["paid"] else "not started") if c else None, "bought_later": x.get("bought_later")}


def _order_rows(b, pid):
    lo, hi = b["lo"] or "0000", b["hi"] or "9999"
    return [o for o in b["orders"].values() if pid in o["products"] and lo <= str(o["t"].date()) <= hi]


def _count(facts):
    return {"views": sum(bool(x["viewed"]) for x in facts), "carts": sum(bool(x["added"]) for x in facts),
            "checkout": sum(bool(x["checkout"]) for x in facts), "left": sum(x["left"] for x in facts)}


@app.get("/api/prices/shoppers")
def shoppers(date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False):
    """Every product with shopper activity in the dates, everyone who left checkout, and cart rate by price gap across all products."""
    b = build(date_from, date_to, include_excluded)
    if not b["prices"]:
        return {"products": [], "left": [], "bands": [], "summary": {}}
    people = _outcomes(b)
    by_pid = defaultdict(list)
    for x in b["facts"].values():
        by_pid[x["pid"]].append(x)
    products = []
    for pid, xs in by_pid.items():
        p = b["cat"].by_id[pid]
        products.append({"product_id": pid, "name": p["name"], "brand": p["brand"], **_count(xs), "orders": len(_order_rows(b, pid))})
    products.sort(key=lambda r: (-r["views"], r["name"] or ""))
    left = sorted((_visit(b, x, people) for x in b["facts"].values() if x["left"]), key=lambda r: r["at"], reverse=True)
    bands = {k: {"band": k, "label": label, "views": 0, "carts": 0, "checkout": 0, "left": 0, "ordered": 0} for k, label in BANDS}
    unknown = 0
    for x in b["facts"].values():
        if not x["viewed"]:  # only in a cart carried over from an earlier visit: not a viewing visit of these dates
            continue
        k = band_of(b["prices"].at(x["pid"], x["viewed"], x["price"])["gap"])
        if not k:
            unknown += 1
            continue
        r = bands[k]
        r["views"] += 1
        for key, hit in (("carts", x["added"]), ("checkout", x["checkout"]), ("left", x["left"]), ("ordered", x["ordered"])):
            r[key] += bool(hit)
    no_cart = [c for s, c in b["checkouts"].items() if not c["products"]]
    return {"products": products, "left": left,
            "bands": [{**r, "cart_rate": ratio(r["carts"], r["views"]) if r["views"] else None} for r in bands.values()],
            "summary": {"checkout_visits": len(b["checkouts"]), "cart_unknown": len(no_cart), "left_visits": len({r["session_id"] for r in left}),
                        "band_unknown": unknown, "fresh_hours": FRESH_HOURS}}


@app.get("/api/prices/shoppers/product")
def shopper_product(product_id: str, date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False):
    """One product: day by day the prices and what visitors did, and the visits behind the numbers."""
    b = build(date_from, date_to, include_excluded)
    p = b["cat"].by_id.get(product_id)
    if not p:
        raise HTTPException(404, "unknown product")
    if not b["prices"]:
        return {"product": p, "days": [], "visits": []}
    xs = [x for x in b["facts"].values() if x["pid"] == product_id]
    people = _outcomes(b)
    people.update(_people([x["s"] for x in xs if x["s"] not in people]))
    visits = sorted((_visit(b, x, people) for x in xs), key=lambda r: r["at"], reverse=True)
    orders = _order_rows(b, product_id)
    daily = defaultdict(lambda: {"views": 0, "carts": 0, "checkout": 0, "left": 0, "orders": 0})
    for x in xs:
        for key, when in (("views", x["viewed"] or x["added"]), ("carts", x["added"]), ("checkout", x["checkout"]), ("left", x["checkout"] if x["left"] else None)):
            if when:
                daily[str(when.date())][key] += 1
    for o in orders:
        daily[str(o["t"].date())]["orders"] += 1
    price = defaultdict(dict)  # day -> our and each shop's last reading of that day
    for t, v in b["prices"].own.get(product_id, []):
        price[str(t.date())]["ours"] = v
    for s in P.SITES:
        for t, v in b["prices"].shop.get((product_id, s), []):
            price[str(t.date())][s] = v
    known = sorted(set(daily) | set(price))
    start = date_from or (known[0] if known else None)
    end = date_to or (known[-1] if known else None)
    days = []
    if start and end:
        d = date.fromisoformat(start)
        while d <= date.fromisoformat(end) and len(days) < 800:
            k = str(d)
            row = {"day": k, **daily.get(k, {"views": 0, "carts": 0, "checkout": 0, "left": 0, "orders": 0}), "ours": None, **{s: None for s in P.SITES}, **price.get(k, {})}
            shops = [row[s] for s in P.SITES if row[s] is not None]
            row["shop_cheaper"] = bool(row["ours"] and shops and row["ours"] / min(shops) - 1 > 0.01)
            days.append(row)
            d += timedelta(days=1)
    return {"product": {k: p[k] for k in ("product_id", "name", "brand", "size", "image", "price")}, "totals": {**_count(xs), "orders": len(orders)}, "days": days, "visits": visits}


# ---------------------------------------------------------------- add-to-cart value (Funnel & checkout)
@app.get("/api/funnel/cart-value")
def cart_value(date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False, channel: str | None = None):
    """The value of the products added to cart: each product once per visit (quantity and later removal are not counted), at the price on
    the add-to-cart event, else our price recorded at the last refresh before it. Ordered = the same visit placed a valid order with that product."""
    b = build(date_from, date_to, include_excluded)
    w, a = sess_where(date_from, date_to, include_excluded)
    if channel:
        w += " AND s.channel = ?"; a.append(channel)
    visits = q(f"SELECT s.session_id, s.f_cart FROM sessions s WHERE {w}", a) if b["prices"] else []
    wanted = {r["session_id"] for r in visits}
    bought = defaultdict(set)
    for o in b["orders"].values():
        if o["session"]:
            bought[o["session"]] |= o["products"]
    total = ordered = 0.0
    priced, unpriced, identified = set(), 0, set()
    n = 0
    for x in b["facts"].values():
        if not x["added"] or x["s"] not in wanted:
            continue
        identified.add(x["s"])
        price = b["prices"].at(x["pid"], x["added"], x["price"])["price"]
        if not price:
            unpriced += 1
            continue
        n += 1
        priced.add(x["s"])
        total += price
        if x["pid"] in bought.get(x["s"], ()):
            ordered += price
    return {"value": round(total), "ordered": round(ordered), "not_ordered": round(total - ordered), "products": n, "visits": len(priced),
            "unpriced_products": unpriced, "unidentified_visits": sum(1 for r in visits if r["f_cart"] and r["session_id"] not in identified)}


# ---------------------------------------------------------------- the price pop-up of a session event
_EVENT_KEYS = ("product_view", "add_to_cart", "wishlist", "order_placed")
_EVENT_NAMES = ("removed_from_wishlist", "moved_cart_item_to_wishlist", "clicked_favorite_item")  # wishlist actions outside the "wishlist" group


def _catalogue_or_none():
    try:
        return _Catalogue()
    except HTTPException:  # a product sheet from an older version: the session pages must still open
        return None


def tag_events(session_id: str, events: list[dict], raw: dict, cat=None) -> None:
    """Adds `products` to a session's product view, add to cart, wishlist and order events: the catalogue products each is about, with the price
    the event or order carried. Events whose product cannot be identified get none. `raw`: event id -> its raw_event_log row (x = extra_data)."""
    wanted = [e for e in events if e.get("event_key") in _EVENT_KEYS or e.get("event_name") in _EVENT_NAMES]
    if not wanted:
        return
    cat = cat or _catalogue_or_none()
    if not cat or not cat.rows:
        return
    lines, in_visit = defaultdict(dict), defaultdict(dict)
    ids = [str(e["order_id"]).lower() for e in wanted if e.get("order_id")]
    if any(e.get("event_key") == "order_placed" for e in wanted) and prices._have("order_lines"):
        for r in q(f"""SELECT o.order_id, o.session_id, l.product_id, l.product_name, l.price FROM orders_clean o JOIN order_lines l ON l.order_id = o.order_id
                       WHERE o.session_id = ? {"OR o.order_id IN (" + ",".join("?" * len(ids)) + ")" if ids else ""}""", [session_id, *ids]):
            pid = r["product_id"] if r["product_id"] in cat.by_id else cat.exact.get((r["product_name"] or "").strip().lower())
            if pid:
                lines[r["order_id"]][pid] = r["price"] or None
                if r["session_id"] == session_id:
                    in_visit[r["order_id"]][pid] = r["price"] or None
    for e in wanted:
        if e.get("event_key") == "order_placed":
            oid = str(e.get("order_id") or "").lower()
            # the order the event names, else the visit's order when there is only one (with several we cannot tell which)
            found = list((lines.get(oid) or (next(iter(in_visit.values())) if not oid and len(in_visit) == 1 else {})).items())
            source = "order"
        else:
            r = raw.get(e.get("id")) or {}
            f = _payload(r.get("x"))
            found = list(dict(cat.of_event({"k": e.get("event_key"), "path": e.get("path"), "product_name": e.get("product_name")}, f)).items())
            source = "add to cart" if e.get("event_key") == "add_to_cart" else "event"
        if found:
            e["products"] = [{"product_id": pid, "name": cat.by_id[pid]["name"], "price": price or None, "price_source": source if price else None} for pid, price in found]


_ACTIONS = (("order_placed", "Ordered"), ("add_to_cart", "Added to cart"), ("wishlist", "Wishlist"), ("product_view", "Viewed"))  # furthest first


def session_products(session_ids: list[str]) -> dict:
    """For the session list: visit -> the products of its view, cart, wishlist and order events, one entry per product with the furthest
    thing done with it and when (the moment the price pop-up compares), furthest first."""
    cat = _catalogue_or_none() if session_ids and prices._have("events_clean") else None
    if not cat or not cat.rows:
        return {}
    by_session, raw = defaultdict(list), {}
    for i in range(0, len(session_ids), 500):
        part = session_ids[i:i + 500]
        for e in q(f"""SELECT e.id, e.session_id, e.ts_ist AS at, e.event_name, e.event_key, e.path, e.product_name, e.order_id, r.extra_data::VARCHAR AS x
                       FROM events_clean e JOIN raw_event_log r ON r.id = e.id WHERE e.session_id IN ({','.join('?' * len(part))}) AND NOT e.is_dup
                       AND (e.event_key IN ({','.join('?' * len(_EVENT_KEYS))}) OR e.event_name IN ({','.join('?' * len(_EVENT_NAMES))}))
                       ORDER BY e.ts, e.id""", [*part, *_EVENT_KEYS, *_EVENT_NAMES]):
            raw[e["id"]] = {"x": e.pop("x")}
            by_session[e["session_id"]].append(e)
    return best_products(by_session, raw, cat)


def best_products(by_session: dict, raw: dict, cat) -> dict:
    """session_products for events already in hand: `by_session` maps a visit to its product events (id, at, event_name, event_key, path, product_name,
    order_id), `raw` event id -> {"x": payload text}. Also used by Real Time, whose events are not in the local copy yet."""
    rank = {k: (i, label) for i, (k, label) in enumerate(_ACTIONS)}
    out = {}
    for sid, events in by_session.items():
        tag_events(sid, events, raw, cat)
        best = {}
        for e in events:
            r, label = rank.get(e["event_key"], rank["wishlist"])
            if e["event_name"] == "removed_from_wishlist":
                label = "Removed from wishlist"
            for p in e.get("products", []):
                old = best.get(p["product_id"])
                if not old or r <= old["rank"]:
                    price = p["price"] or (old["price"] if old and old["rank"] == r else None)
                    best[p["product_id"]] = {**p, "price": price, "price_source": p["price_source"] or (old["price_source"] if price else None),
                                             "at": e["at"], "did": label, "rank": r}
        if best:
            out[sid] = [{k: v for k, v in p.items() if k != "rank"} for p in sorted(best.values(), key=lambda p: p["rank"])]
    return out


def tag_event_rows(rows: list[dict], stored: dict) -> None:
    """The same `products` for rows of the Events tab, which come from many visits. `stored`: event id -> its raw_event_log row."""
    cat = _catalogue_or_none() if rows and prices._have("events_clean") else None
    if not cat:
        return
    by_session = defaultdict(list)
    for r in rows:
        by_session[r["session_id"]].append(r)
    for sid, part in by_session.items():
        tag_events(sid, part, stored, cat)


@app.get("/api/prices/product")
def price_of_product(product_id: str, at: str | None = None, price: float | None = None, price_source: str | None = None,
                     date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False):
    """One product's comparison row, and (with `at`, IST) what was asked at that moment. `price` = what the event itself carried."""
    row = next((r for r in prices._rows(date_from, date_to, include_excluded) if r["product_id"] == product_id), None)
    if not row:
        raise HTTPException(404, "unknown product")
    then = None
    if at:
        try:
            t = datetime.fromisoformat(at).replace(tzinfo=None)
        except ValueError:
            raise HTTPException(422, "at must be a date and time")
        b = _Prices()
        then = b.at(product_id, t, price)
        if price and price_source:
            then["price_source"] = price_source
        then["shops"] = {s: b.as_of(b.shop.get((product_id, s), []), t) for s in P.SITES}
        then["at"] = at
        then["fresh_hours"] = FRESH_HOURS
    from .products import OFFER_RULES  # here, not at the top: products imports the price modules
    return {"row": row, "then": then, "offer_rules": OFFER_RULES}
