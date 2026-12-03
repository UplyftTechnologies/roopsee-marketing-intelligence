"""The ad performance map (Meta Ads -> Performance map): one row per ad that spent money in the dates, with Meta's numbers and our own tracked ones.

Spend, purchases, add-to-carts ... are Meta's (raw_meta_insights). Visits, carts, orders and revenue are ours: visits tied to the ad (session_attrib,
by its id or name in the link) and orders credited to those visits like everywhere else (a direct purchase goes to the last ad visit within 7 days).
"""
from fastapi import HTTPException

from .core import app, one, q
from .deeper import ad_image_url

TYPES = {"video": "Video", "image": "Image or carousel", "catalog": "Catalogue", "unknown": "Type not known"}
TIED = "('id', 'name', 'probable')"  # how session_attrib says a visit belongs to an ad


def ad_type(entity: dict, name: str, link_media: str | None = None) -> str:
    """Catalogue: a product-set ad (or one named so). Video: the creative has a video. Anything else Meta described is an image or carousel.
    Before the creative details are synced, the ad's name and the media_type= on its links are all there is."""
    n = str(name or "").lower()
    if entity.get("product_set_id") or "catalog" in n:
        return "catalog"
    kind = str(entity.get("object_type") or "").upper()
    if kind in ("PRIVACY_CHECK_FAIL", "INVALID"):  # Meta would not say
        kind = ""
    if entity.get("video_id") or kind == "VIDEO":
        return "video"
    if kind:
        return "image"
    if link_media in ("video", "image"):
        return link_media
    return "video" if n.startswith(("vid_", "vid ", "video")) or "_vid_" in n or "video" in n else "unknown"


def _have(table: str, column: str | None = None) -> bool:
    if column:
        return bool(q("SELECT 1 FROM information_schema.columns WHERE table_name = ? AND column_name = ?", [table, column]))
    return bool(q("SELECT 1 FROM information_schema.tables WHERE table_name = ?", [table]))


def _entities() -> dict:
    extra = ", object_type, video_id, product_set_id" if _have("raw_meta_entities", "object_type") else ""
    return {r["entity_id"]: r for r in q(f"SELECT entity_id, name, effective_status{extra} FROM raw_meta_entities WHERE entity_type = 'ad'")}


def _ours(lo: str, hi: str, include_excluded: bool, by_day: str | None = None) -> dict:
    """Our visits / carts and orders / revenue per ad (or per day of one ad)."""
    if not (_have("session_attrib") and _have("sessions")):
        return {}
    ex = "" if include_excluded else " AND NOT s.is_excluded"
    oex = "" if include_excluded else " AND NOT o.is_excluded"
    vkey, okey = ("s.date_ist", "o.date_ist") if by_day else ("a.ad_id", "a.ad_id")
    one_ad, args = (" AND a.ad_id = ?", [by_day]) if by_day else ("", [])
    out: dict = {}
    for r in q(f"""SELECT {vkey} AS k, count(*) AS visits, count(*) FILTER (WHERE s.f_cart) AS carts FROM sessions s JOIN session_attrib a USING (session_id)
                   WHERE a.ad_match IN {TIED} AND s.date_ist BETWEEN ? AND ?{ex}{one_ad} GROUP BY 1""", [lo, hi, *args]):
        out[str(r["k"])] = {"visits": r["visits"], "carts": r["carts"], "orders": 0, "revenue": 0.0}
    if _have("orders_clean"):
        for r in q(f"""SELECT {okey} AS k, count(*) AS orders, coalesce(sum(o.revenue), 0) AS revenue FROM orders_clean o JOIN session_attrib a ON a.session_id = o.credit_session_id
                       WHERE o.is_valid AND a.ad_match IN {TIED} AND o.date_ist BETWEEN ? AND ?{oex}{one_ad} GROUP BY 1""", [lo, hi, *args]):
            out.setdefault(str(r["k"]), {"visits": 0, "carts": 0}).update(orders=r["orders"], revenue=float(r["revenue"] or 0))
    return out


NUMBERS = """sum(spend) AS spend, sum(impressions) AS impressions, sum(link_clicks) AS link_clicks, sum(purchases) AS purchases, sum(purchase_value) AS value,
    sum(add_to_cart) AS atc, sum(initiate_checkout) AS checkouts"""


def _clean(r: dict) -> dict:
    for k in ("spend", "value"):
        r[k] = round(float(r[k] or 0), 2)
    for k in ("impressions", "link_clicks", "purchases", "atc", "checkouts"):
        r[k] = int(round(float(r[k] or 0)))
    return r


@app.get("/api/meta/map")
def meta_map(date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False):
    """Every ad that spent in the dates."""
    if not _have("raw_meta_insights") or not one("SELECT count(*) AS n FROM raw_meta_insights")["n"]:
        return {"connected": False, "ads": []}
    lo, hi = date_from or "2000-01-01", date_to or "2999-12-31"
    rows = q(f"""SELECT ad_id, max(ad_name) AS ad_name, max(adset_id) AS adset_id, max(adset_name) AS adset, max(campaign_id) AS campaign_id, max(campaign_name) AS campaign, {NUMBERS}
                 FROM raw_meta_insights WHERE date BETWEEN ? AND ? AND ad_id IS NOT NULL GROUP BY ad_id HAVING sum(spend) > 0 ORDER BY round(sum(spend), 2) DESC, ad_id""", [lo, hi])
    ents = _entities()
    media = {r["ad_id"]: r["m"] for r in q("SELECT ad_id, any_value(media_type) AS m FROM session_ads WHERE ad_id IS NOT NULL AND media_type IS NOT NULL GROUP BY 1")} if _have("session_ads") else {}
    ours = _ours(lo, hi, include_excluded)
    for r in rows:
        _clean(r)
        e = ents.get(r["ad_id"], {})
        r["name"] = r.pop("ad_name") or e.get("name") or r["ad_id"]
        r["status"] = e.get("effective_status")
        r["type"] = ad_type(e, r["name"], media.get(r["ad_id"]))
        r["image"] = ad_image_url(r["ad_id"])
        r.update(ours.get(r["ad_id"], {"visits": 0, "carts": 0, "orders": 0, "revenue": 0.0}))
    synced = any(e.get("object_type") for e in ents.values())
    return {"connected": True, "ads": rows, "types": TYPES, "types_synced": synced}


@app.get("/api/meta/map/ad")
def meta_map_ad(ad_id: str, date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False):
    """One ad, day by day, for the panel that opens when its picture is clicked."""
    lo, hi = date_from or "2000-01-01", date_to or "2999-12-31"
    days = q(f"SELECT date, {NUMBERS} FROM raw_meta_insights WHERE ad_id = ? AND date BETWEEN ? AND ? GROUP BY date ORDER BY date", [ad_id, lo, hi])
    if not days:
        raise HTTPException(404, "this ad did not run in these dates")
    ours = _ours(lo, hi, include_excluded, by_day=ad_id)
    for r in days:
        _clean(r)
        r["date"] = str(r["date"])
        r.update(ours.pop(r["date"], {"visits": 0, "carts": 0, "orders": 0, "revenue": 0.0}))
    for d, o in ours.items():  # a visit or order on a day without spend still shows
        days.append({"date": d, "spend": 0.0, "impressions": 0, "link_clicks": 0, "purchases": 0, "value": 0.0, "atc": 0, "checkouts": 0, **o})
    return {"ad_id": ad_id, "days": sorted(days, key=lambda r: r["date"])}
