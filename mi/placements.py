"""Meta ad placements, read from the parameters on our own ad links (not from Meta): where the ad was shown (placement=), who it was aimed at
(audience=), image or video (media_type=), and the campaign / ad set / ad. Everything here counts our tracked visits and orders; there is no spend
or impressions per placement (that needs Meta's API).

session_ads (built by the rebuild, one row per visit whose links carry any of these) keeps the first value of each seen in the visit. A placement
value that is cut off or was never filled in by Meta is kept as such, never guessed. Links began to carry placement= in late November 2026:
older visits are "Not recorded".
"""
from collections import Counter

from fastapi import HTTPException, Query

from .core import app, one, q, ratio
from .placement_sql import CUT, NONE, SPECIAL, UNFILLED


def label(placement: str | None) -> str:
    key = placement or NONE
    return SPECIAL.get(key) or key.replace("_", " ")


def ready() -> bool:
    return bool(q("SELECT 1 FROM information_schema.tables WHERE table_name = 'session_ads'"))


# filter name -> the column of the view below it narrows
DIMS = {"placement": "placement", "platform": "platform", "audience": "audience", "media": "media_type", "campaign": "campaign", "adset": "adset", "ad": "ad"}


def _view() -> str:
    """One row per Meta ad visit (Paid Meta, or any visit whose link names a placement), with its ad details."""
    return f"""
    SELECT s.session_id, s.date_ist, s.started_at, s.visitor_key, s.user_id, s.is_excluded, s.excl_reason, s.is_bounce, s.f_product, s.f_cart, s.f_checkout,
      s.f_quiz_done, s.duration_s, s.events, s.landing_path, s.city, s.device, s.is_app,
      coalesce(a.placement, '{NONE}') AS placement, coalesce(a.platform, 'Unknown') AS platform, coalesce(a.audience, '{NONE}') AS audience,
      coalesce(a.media_type, '{NONE}') AS media_type, coalesce(s.campaign, '(not set)') AS campaign, coalesce(a.adset_id, a.adset_name, '{NONE}') AS adset,
      coalesce(a.ad_id, a.ad_name, '{NONE}') AS ad, a.campaign_name, a.adset_name, a.ad_name, a.placement_raw
    FROM sessions s LEFT JOIN session_ads a USING (session_id)
    WHERE s.channel = 'Paid Meta' OR a.placement_raw IS NOT NULL"""


def _names() -> dict:
    """id -> a readable name, for campaigns, ad sets and ads: Meta's own name when synced, else the name our links carried most often."""
    out = {"campaign": {}, "adset": {}, "ad": {}}
    for kind, key, name in (("campaign", "campaign", "campaign_name"), ("adset", "adset", "adset_name"), ("ad", "ad", "ad_name")):
        for r in q(f"""SELECT {key} AS k, {name} AS n, count(*) AS c FROM ({_view()}) WHERE {name} IS NOT NULL AND {key} <> '{NONE}'
                       GROUP BY 1, 2 ORDER BY 3, 2"""):
            out[kind][r["k"]] = r["n"].replace("+", " ")  # ordered by count: the commonest name wins
    if q("SELECT 1 FROM information_schema.tables WHERE table_name = 'raw_meta_entities'"):
        for r in q("SELECT entity_type AS kind, entity_id AS k, name AS n FROM raw_meta_entities WHERE name IS NOT NULL"):
            if r["kind"] in out:
                out[r["kind"]][r["k"]] = r["n"]
    return out


def _show(dim: str, value: str, names: dict) -> str:
    if dim == "placement":
        return label(value)
    if value in (NONE, "(not set)"):
        return "Not recorded"
    if dim == "audience":
        return value.replace("_", " ").capitalize()
    if dim == "media":
        return value.capitalize()
    if dim == "platform":
        return "Not known" if value == "Unknown" else value
    return str(names.get(dim, {}).get(value) or value).replace("+", " ")


def _where(d_from, d_to, include_excluded, picked: dict) -> tuple[str, list]:
    w, a = ["v.date_ist BETWEEN ? AND ?"], [d_from or "2000-01-01", d_to or "2999-12-31"]
    if not include_excluded:
        w.append("NOT v.is_excluded")
    for dim, values in picked.items():
        if values:
            w.append(f"v.{DIMS[dim]} IN ({', '.join('?' * len(values))})")
            a += list(values)
    return " AND ".join(w), a


def _picked(placement, platform, audience, media, campaign, adset, ad) -> dict:
    return {"placement": placement, "platform": platform, "audience": audience, "media": media, "campaign": campaign, "adset": adset, "ad": ad}


def _distinct(options: list[dict]) -> list[dict]:
    """Choices that read the same (two ads with one name) get the end of their id, so they can be told apart."""
    seen = Counter(o["label"] for o in options)
    return [{**o, "label": f"{o['label']} (…{str(o['value'])[-6:]})"} if seen[o["label"]] > 1 else o for o in options]


COUNTS = """count(*) AS visits, count(DISTINCT v.visitor_key) AS visitors, count(*) FILTER (WHERE v.is_bounce) AS bounced, count(*) FILTER (WHERE v.f_product) AS product,
    count(*) FILTER (WHERE v.f_cart) AS carts, count(*) FILTER (WHERE v.f_checkout) AS checkouts, count(*) FILTER (WHERE v.f_quiz_done) AS quiz, median(v.duration_s) AS median_s"""


def _rates(r: dict) -> dict:
    r.update(bounce_rate=ratio(r["bounced"], r["visits"]), product_rate=ratio(r["product"], r["visits"]), cart_rate=ratio(r["carts"], r["visits"]))
    return r


def _orders(d_from, d_to, include_excluded, picked: dict, group: str) -> dict:
    """Orders and revenue credited to the ad visits (the same credit as everywhere else: a direct purchase goes to the last ad visit within 7 days)."""
    w, a = _where(None, None, True, picked)  # the dates and hidden traffic are the order's own
    ex = "" if include_excluded else " AND NOT o.is_excluded"
    return {r["k"]: r for r in q(f"""SELECT v.{group} AS k, count(*) AS orders, coalesce(sum(o.revenue), 0) AS revenue
        FROM orders_clean o JOIN ({_view()}) v ON v.session_id = o.credit_session_id
        WHERE o.is_valid AND o.date_ist BETWEEN ? AND ?{ex} AND {w} GROUP BY 1""", [d_from or "2000-01-01", d_to or "2999-12-31", *a])}


def _with_orders(rows: list[dict], orders: dict, key: str = "k") -> list[dict]:
    for r in rows:
        o = orders.get(r[key], {})
        r.update(orders=o.get("orders", 0), revenue=float(o.get("revenue", 0) or 0))
    return rows


@app.get("/api/meta/placements")
def meta_placements(date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False,
                    placement: list[str] | None = Query(None), platform: list[str] | None = Query(None), audience: list[str] | None = Query(None),
                    media: list[str] | None = Query(None), campaign: list[str] | None = Query(None), adset: list[str] | None = Query(None), ad: list[str] | None = Query(None)):
    """One row per placement for the dates and filters, the choices each filter offers, and how much of the Meta traffic names a placement at all."""
    if not ready():
        return {"ready": False}
    picked = _picked(placement, platform, audience, media, campaign, adset, ad)
    names = _names()
    w, a = _where(date_from, date_to, include_excluded, picked)
    rows = [_rates(r) for r in q(f"SELECT v.placement AS k, any_value(v.platform) AS platform, {COUNTS} FROM ({_view()}) v WHERE {w} GROUP BY 1 ORDER BY visits DESC, 1", a)]
    _with_orders(rows, _orders(date_from, date_to, include_excluded, picked, "placement"))
    hidden = {}
    if not include_excluded:
        hw, ha = _where(date_from, date_to, True, picked)
        hidden = {r["k"]: r["n"] for r in q(f"SELECT v.placement AS k, count(*) AS n FROM ({_view()}) v WHERE {hw} AND v.is_excluded GROUP BY 1", ha)}
    for r in rows:
        r.update(label=label(r["k"]), hidden=hidden.pop(r["k"], 0))
    for k, n in sorted(hidden.items(), key=lambda kv: -kv[1]):  # placements whose visits are ALL hidden still show, so nothing disappears silently
        rows.append(_rates({"k": k, "platform": None, "label": label(k), "hidden": n, "visits": 0, "visitors": 0, "bounced": 0, "product": 0, "carts": 0, "checkouts": 0,
                            "quiz": 0, "median_s": None, "orders": 0, "revenue": 0.0}))
    total = _rates(one(f"SELECT {COUNTS}, count(*) FILTER (WHERE v.placement NOT IN ('{NONE}', '{CUT}', '{UNFILLED}')) AS recorded FROM ({_view()}) v WHERE {w}", a))
    total.update(orders=sum(r["orders"] for r in rows), revenue=sum(r["revenue"] for r in rows), hidden=sum(r["hidden"] for r in rows))
    ow, oa = _where(date_from, date_to, include_excluded, {})
    options = {}
    for dim, col in DIMS.items():
        got = q(f"SELECT v.{col} AS value, count(*) AS n FROM ({_view()}) v WHERE {ow} GROUP BY 1 ORDER BY n DESC, 1 LIMIT 300", oa)
        have = {r["value"] for r in got}
        got += [{"value": x, "n": 0} for x in (picked[dim] or []) if x not in have]  # a chosen value stays in the list, so it can be unchosen
        options[dim] = _distinct([{**r, "label": _show(dim, r["value"], names)} for r in got])
    since = one("SELECT min(s.date_ist) AS d FROM sessions s JOIN session_ads a USING (session_id) WHERE a.placement_raw IS NOT NULL").get("d")
    return {"ready": True, "rows": rows, "totals": total, "options": options, "recorded_since": since}


@app.get("/api/meta/placements/detail")
def meta_placement_detail(key: str, date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False,
                          platform: list[str] | None = Query(None), audience: list[str] | None = Query(None), media: list[str] | None = Query(None),
                          campaign: list[str] | None = Query(None), adset: list[str] | None = Query(None), ad: list[str] | None = Query(None)):
    """The ads and the latest visits of one placement (under the same filters), and why any of its visits are hidden."""
    if not ready():
        raise HTTPException(404, "placements are not built yet")
    picked = _picked([key], platform, audience, media, campaign, adset, ad)
    names = _names()
    w, a = _where(date_from, date_to, include_excluded, picked)
    ads = [_rates(r) for r in q(f"SELECT v.ad AS k, any_value(v.adset) AS adset, any_value(v.campaign) AS campaign, {COUNTS} FROM ({_view()}) v WHERE {w} GROUP BY 1 ORDER BY visits DESC, 1 LIMIT 100", a)]
    _with_orders(ads, _orders(date_from, date_to, include_excluded, picked, "ad"))
    for r in ads:
        r.update(label=_show("ad", r["k"], names), adset_label=_show("adset", r["adset"], names), campaign_label=_show("campaign", r["campaign"], names))
    visits = q(f"""SELECT v.session_id, timezone('Asia/Kolkata', v.started_at) AS at, v.duration_s, v.events, v.landing_path, v.city, v.device, v.is_app,
                   v.f_product, v.f_cart, v.f_checkout, v.is_excluded, v.excl_reason, v.campaign, v.ad FROM ({_view()}) v WHERE {w} ORDER BY v.started_at DESC LIMIT 100""", a)
    for r in visits:
        r.update(campaign_label=_show("campaign", r["campaign"], names), ad_label=_show("ad", r["ad"], names))
    hw, ha = _where(date_from, date_to, True, picked)
    reasons = q(f"""SELECT reason, count(*) AS n FROM (SELECT unnest(string_split(coalesce(v.excl_reason, 'other'), ',')) AS reason FROM ({_view()}) v WHERE {hw} AND v.is_excluded)
                    GROUP BY 1 ORDER BY 2 DESC LIMIT 8""", ha)
    return {"key": key, "label": label(key), "ads": ads, "visits": visits, "hidden_reasons": reasons}


def session_ad(session_id: str) -> dict | None:
    """The ad details of one visit, for the session page."""
    if not ready():
        return None
    r = one("SELECT * FROM session_ads WHERE session_id = ?", [session_id])
    if not r:
        return None
    return {"placement": label(r["placement"]) if r["placement"] else None, "audience": _show("audience", r["audience"], {}) if r["audience"] else None,
            "media": _show("media", r["media_type"], {}) if r["media_type"] else None}
