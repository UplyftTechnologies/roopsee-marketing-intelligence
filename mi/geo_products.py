"""Map: product views and searches by place.

Where `geo` places orders by their delivery address, this places *browsing*: a product view or a search is put where the visitor was
browsing from (the IP location kept on the visit). Most visitors never type an address, so the delivery address would miss nearly all of
them. IP places are approximate (mobile carriers and VPNs can show another city), which the page says.

  kind=views      product-detail views (the `product_view` events), by product name
  kind=searches   searches the shop box answered (the Searches page's "Search" rows; shop-filter dead ends are left out, as there), by term

At pincode level a visit is placed by the delivery pincode the visitor typed in that visit, so only those visits are on the map.
Whatever cannot be placed is returned as `unplaced`, so the areas plus `unplaced` always add up to the total.
"""
import re
from collections import Counter, defaultdict
from datetime import date

from fastapi import HTTPException

from .core import app, q
from .geo import LEVELS, _data, canon_state, key, locate_city, locate_pin
from .searches import searches as search_report

KINDS = ("views", "searches")
NO_NAME = {"views": "(unnamed product)", "searches": "(no term)"}
TOP_PER_AREA = 10
TOP_ITEMS = 300


def _place(level, st_raw, city, pin):
    """(identity, display name, (lat, lon), canonical state) of a visit's place, or (None, name, None, state) when it cannot go on the map."""
    st = canon_state(st_raw)
    if level == "state":
        return st, st or st_raw, (_data()["centres"].get(st) if st else None), st
    if level == "city":
        pt = locate_city(city, st) if city else None
        return (f"{key(city)}|{st or ''}" if city and pt else None), (f"{city}" + (f", {st}" if st else "") if city else None), pt, st
    pt = locate_pin(pin) if pin and re.fullmatch(r"\d{6}", str(pin)) else None
    if pt and not st:
        st = canon_state(_data()["pins"][str(pin)][2])
    return (str(pin) if pt else None), str(pin or ""), pt, st


def _view_rows(date_from, date_to, include_excluded, item):
    """(per place and product: views, per place: views and visits) of product-detail views, from the visit's place."""
    place = "coalesce(s.city, e.city_n) AS city, coalesce(s.region, e.region_n) AS st, s.pincode AS pin"
    name = f"coalesce(nullif(trim(e.product_name), ''), '{NO_NAME['views']}')"
    where = ("e.event_key = 'product_view' AND NOT e.is_dup AND e.ts_ist::DATE BETWEEN ? AND ? AND (? OR NOT s.is_excluded)"
             + (f" AND lower({name}) = ?" if item else ""))
    args = [date_from or date.min, date_to or date.max, include_excluded] + ([item.lower()] if item else [])
    src = "FROM events_clean e JOIN sessions s ON s.session_id = e.session_id"
    by_item = q(f"SELECT {place}, {name} AS item, count(*) AS n {src} WHERE {where} GROUP BY ALL", args)
    by_place = q(f"SELECT {place}, count(*) AS n, count(DISTINCT e.session_id) AS visits {src} WHERE {where} GROUP BY ALL", args)
    return by_item, by_place


def _search_rows(date_from, date_to, include_excluded, item, no_results, need_pins):
    """The same two tables for searches, from the Searches report's own de-duplicated rows."""
    rows = [r for r in search_report(date_from, date_to, include_excluded)["rows"] if r["kind"] == "Search"]
    if no_results:
        rows = [r for r in rows if r["status"] == "No results"]
    for r in rows:
        r["item"] = r["term"] or NO_NAME["searches"]
    if item:
        rows = [r for r in rows if r["item"].lower() == item.lower()]
    pins = {}
    if need_pins and rows:
        pins = {r["session_id"]: r["pincode"] for r in q("SELECT session_id, pincode FROM sessions WHERE pincode IS NOT NULL")}
    items, places, sessions = Counter(), Counter(), defaultdict(set)
    nores = Counter()
    for r in rows:
        p = (r.get("city"), r.get("region"), pins.get(r.get("session_id")))
        # a term is counted case-insensitively and shown the way it was most often written
        items[(*p, r["item"])] += 1
        places[p] += 1
        if r["status"] == "No results":
            nores[p] += 1
        if r.get("session_id"):
            sessions[p].add(r["session_id"])
    by_item = [{"city": p[0], "st": p[1], "pin": p[2], "item": i, "n": n} for (*p, i), n in items.items()]
    by_place = [{"city": p[0], "st": p[1], "pin": p[2], "n": n, "visits": len(sessions[p]), "no_results": nores[p]} for p, n in places.items()]
    return by_item, by_place


@app.get("/api/geo/products")
def geo_products(kind: str = "views", level: str = "state", item: str | None = None, no_results: bool = False,
                 date_from: date | None = None, date_to: date | None = None, include_excluded: bool = False, limit: int = 1500):
    """One row per area with product views or searches, the visits behind them, the top products or terms, and where to draw it.
    `item` narrows to one product / term; `no_results` (searches only) to the searches that found nothing."""
    if kind not in KINDS:
        raise HTTPException(400, f"kind must be one of {list(KINDS)}")
    if level not in LEVELS:
        raise HTTPException(400, f"level must be one of {list(LEVELS)}")
    item = (item or "").strip() or None
    if kind == "views":
        by_item, by_place = _view_rows(date_from, date_to, include_excluded, item)
    else:
        by_item, by_place = _search_rows(date_from, date_to, include_excluded, item, no_results, level == "pincode")

    # everything below groups raw places (as the visit recorded them) onto map areas; a name counts the same however it was cased
    shown: dict = defaultdict(Counter)  # lower-cased name -> the spellings seen
    names: dict = defaultdict(Counter)  # area identity (None = not on the map) -> lower-cased name -> count
    overall: Counter = Counter()
    for r in by_item:
        low = r["item"].lower()
        shown[low][r["item"]] += r["n"]
        names[_place(level, r["st"], r["city"], r["pin"])[0]][low] += r["n"]
        overall[low] += r["n"]
    areas: dict = {}
    unplaced = {"count": 0, "visits": 0, "no_results": 0}
    unplaced_rows: Counter = Counter()
    for r in by_place:
        ident, name, pt, st = _place(level, r["st"], r["city"], r["pin"])
        if not ident or not pt:
            unplaced["count"] += r["n"]; unplaced["visits"] += r["visits"]; unplaced["no_results"] += r.get("no_results", 0)
            unplaced_rows[name or "No location"] += r["n"]
            continue
        a = areas.setdefault(ident, {"key": ident, "name": name, "state": st, "lat": pt[0], "lon": pt[1], "count": 0, "visits": 0, "no_results": 0})
        a["count"] += r["n"]; a["visits"] += r["visits"]; a["no_results"] += r.get("no_results", 0)
    for ident, a in areas.items():
        a["top"] = [{"name": shown[n].most_common(1)[0][0], "count": c} for n, c in names[ident].most_common(TOP_PER_AREA)]
    out = sorted(areas.values(), key=lambda a: (-a["count"], a["name"]))

    # the list of products / terms to choose from
    items = [{"name": shown[low].most_common(1)[0][0], "count": n} for low, n in sorted(overall.items(), key=lambda x: (-x[1], x[0]))[:TOP_ITEMS]]

    total = {"count": sum(a["count"] for a in out) + unplaced["count"], "visits": sum(a["visits"] for a in out) + unplaced["visits"],
             "no_results": sum(a["no_results"] for a in out) + unplaced["no_results"]}
    return {"kind": kind, "level": level, "item": item, "no_results": bool(no_results and kind == "searches"),
            "basis": "pincode_entered" if level == "pincode" else "visitor",
            "areas": out[:max(1, min(int(limit), 5000))], "area_count": len(out), "totals": total, "unplaced": unplaced,
            "unplaced_rows": [{"name": n, "count": c} for n, c in unplaced_rows.most_common(10)], "items": items}
