"""The ad performance map (Meta Ads -> Performance map): one row per ad that spent money in the dates, with Meta's numbers and our own tracked ones.

Spend, purchases, add-to-carts, engagement ... are Meta's (raw_meta_insights: its columns, plus counts read from the stored `actions` list).
Visits, quiz, carts, orders and revenue are ours: visits tied to the ad (session_attrib, by its id or name in the link) and orders credited to those
visits like everywhere else (a direct purchase goes to the last ad visit within 7 days). A visit "started the quiz" when it sent quiz_started,
answered a question or finished it: the start event alone is often missing.
"""
from fastapi import HTTPException

from .core import app, one, q
from .deeper import ad_image_url
from .meta import campaign_names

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


ANSWERED = "('clicked_quiz_option', 'quiz_answer_filled')"
NOTHING = {"visits": 0, "engaged": 0, "bounced": 0, "quiz_started": 0, "quiz_done": 0, "product": 0, "carts": 0, "checkout_visits": 0, "orders": 0, "revenue": 0.0}


def _ours(lo: str, hi: str, include_excluded: bool, by_day: str | None = None, daily: bool = False) -> dict:
    """Our visits (and what they did) and orders / revenue per ad (or per day of one ad: by_day = its id).
    daily: for every ad and day at once, keyed (ad id, date)."""
    if not (_have("session_attrib") and _have("sessions")):
        return {}
    ex = "" if include_excluded else " AND NOT s.is_excluded"
    oex = "" if include_excluded else " AND NOT o.is_excluded"
    vkey, okey = ("s.date_ist", "o.date_ist") if by_day else ("a.ad_id || '|' || s.date_ist::VARCHAR", "a.ad_id || '|' || o.date_ist::VARCHAR") if daily else ("a.ad_id", "a.ad_id")
    one_ad, args = (" AND a.ad_id = ?", [by_day]) if by_day else ("", [])
    out: dict = {}

    def key(k):
        return tuple(str(k).split("|", 1)) if daily else str(k)
    answered = f" OR s.session_id IN (SELECT session_id FROM session_events WHERE event_name IN {ANSWERED})" if _have("session_events") else ""
    for r in q(f"""SELECT {vkey} AS k, count(*) AS visits, count(*) FILTER (WHERE NOT s.is_bounce) AS engaged, count(*) FILTER (WHERE s.is_bounce) AS bounced,
                   count(*) FILTER (WHERE s.f_quiz_start OR s.f_quiz_done{answered}) AS quiz_started, count(*) FILTER (WHERE s.f_quiz_done) AS quiz_done,
                   count(*) FILTER (WHERE s.f_product) AS product, count(*) FILTER (WHERE s.f_cart) AS carts, count(*) FILTER (WHERE s.f_checkout) AS checkout_visits
                   FROM sessions s JOIN session_attrib a USING (session_id) WHERE a.ad_match IN {TIED} AND s.date_ist BETWEEN ? AND ?{ex}{one_ad} GROUP BY 1""", [lo, hi, *args]):
        out[key(r.pop("k"))] = {**NOTHING, **r}
    if _have("orders_clean"):
        for r in q(f"""SELECT {okey} AS k, count(*) AS orders, coalesce(sum(o.revenue), 0) AS revenue FROM orders_clean o JOIN session_attrib a ON a.session_id = o.credit_session_id
                       WHERE o.is_valid AND a.ad_match IN {TIED} AND o.date_ist BETWEEN ? AND ?{oex}{one_ad} GROUP BY 1""", [lo, hi, *args]):
            out.setdefault(key(r["k"]), dict(NOTHING)).update(orders=r["orders"], revenue=float(r["revenue"] or 0))
    return out


# counts Meta only gives inside the stored `actions` list: our name -> its action types, the de-duplicated "omni" total first
ACTIONS = {"registrations": ("omni_complete_registration", "complete_registration"), "video_views": ("video_view",), "engagement": ("post_engagement",),
           "reactions": ("post_reaction",), "saves": ("onsite_conversion.post_save",), "comments": ("comment",),
           "messages": ("onsite_conversion.messaging_conversation_started_7d",), "wishlist": ("omni_add_to_wishlist", "add_to_wishlist")}
COLUMNS = {"spend": "spend", "impressions": "impressions", "clicks": "clicks", "link_clicks": "link_clicks", "lpv": "landing_page_views", "content_views": "view_content",
           "atc": "add_to_cart", "checkouts": "initiate_checkout", "purchases": "purchases", "value": "purchase_value"}
MONEY = ("spend", "value")


def _action(types) -> str:
    found = ", ".join(f"try_cast(list_filter(acts, lambda x: x.action_type = '{t}')[1].value AS DOUBLE)" for t in types)
    return f"sum(coalesce({found}, 0))"


NUMBERS = ", ".join([f"sum({col}) AS {name}" for name, col in COLUMNS.items()] + [f"{_action(types)} AS {name}" for name, types in ACTIONS.items()])


def _insights(where: str) -> str:
    """raw_meta_insights with its `actions` list opened up."""
    return f"""(SELECT *, from_json(actions, '[{{"action_type": "VARCHAR", "value": "VARCHAR"}}]') AS acts FROM raw_meta_insights WHERE {where}) i"""


def _clean(r: dict) -> dict:
    for k in (*COLUMNS, *ACTIONS):
        r[k] = round(float(r[k] or 0), 2) if k in MONEY else int(round(float(r[k] or 0)))
    return r


@app.get("/api/meta/map")
def meta_map(date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False):
    """Every ad that spent in the dates."""
    if not _have("raw_meta_insights") or not one("SELECT count(*) AS n FROM raw_meta_insights")["n"]:
        return {"connected": False, "ads": []}
    lo, hi = date_from or "2000-01-01", date_to or "2999-12-31"
    rows = q(f"""SELECT ad_id, arg_max(ad_name, date) AS ad_name, max(adset_id) AS adset_id, arg_max(adset_name, date) AS adset, max(campaign_id) AS campaign_id, arg_max(campaign_name, date) AS campaign, {NUMBERS}
                 FROM {_insights('date BETWEEN ? AND ? AND ad_id IS NOT NULL')} GROUP BY ad_id HAVING sum(spend) > 0 ORDER BY round(sum(spend), 2) DESC, ad_id""", [lo, hi])
    ents = _entities()
    ours = _ours(lo, hi, include_excluded)
    label = _labeller(ents)
    for r in rows:
        _clean(r)
        label(r)
        r.update(ours.get(r["ad_id"], NOTHING))
    synced = any(e.get("object_type") for e in ents.values())
    return {"connected": True, "ads": rows, "types": TYPES, "types_synced": synced}


def _labeller(ents: dict):
    """A function that names an ad row the way the map does: its name, campaign, status, type and picture as they are now (not as they were when the money was spent)."""
    media = {r["ad_id"]: r["m"] for r in q("SELECT ad_id, any_value(media_type) AS m FROM session_ads WHERE ad_id IS NOT NULL AND media_type IS NOT NULL GROUP BY 1")} if _have("session_ads") else {}
    names = campaign_names(q)

    def label(r: dict) -> dict:
        e = ents.get(r["ad_id"], {})
        ad_name = r.pop("ad_name")
        r["name"], r["campaign"] = e.get("name") or ad_name or r["ad_id"], names.get(r["campaign_id"], r["campaign"])
        r["status"] = e.get("effective_status")
        r["type"] = ad_type(e, r["name"], media.get(r["ad_id"]))
        r["image"] = ad_image_url(r["ad_id"])
        return r
    return label


@app.get("/api/meta/map/ad")
def meta_map_ad(ad_id: str, date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False):
    """One ad, day by day, for the panel that opens when its picture is clicked."""
    lo, hi = date_from or "2000-01-01", date_to or "2999-12-31"
    days = q(f"SELECT date, {NUMBERS} FROM {_insights('ad_id = ? AND date BETWEEN ? AND ?')} GROUP BY date ORDER BY date", [ad_id, lo, hi])
    if not days:
        raise HTTPException(404, "this ad did not run in these dates")
    ours = _ours(lo, hi, include_excluded, by_day=ad_id)
    for r in days:
        _clean(r)
        r["date"] = str(r["date"])
        r.update(ours.pop(r["date"], NOTHING))
    for d, o in ours.items():  # a visit or order on a day without spend still shows
        days.append({"date": d, **{k: 0 for k in (*COLUMNS, *ACTIONS)}, **o})
    return {"ad_id": ad_id, "days": sorted(days, key=lambda r: r["date"])}


@app.get("/api/meta/trend")
def meta_trend(date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False):
    """Every ad that spent in the dates, day by day (the Ad trends tab). Each ad carries its labels and a sparse list of days; a day holds the same
    counts as the map (Meta's and ours) plus `reach`. Rates and costs are never sent: the page works them out from summed counts, so a week or
    several ads together are right, not averages of averages. The page picks which ads to add up, so one request serves every selection."""
    if not _have("raw_meta_insights") or not one("SELECT count(*) AS n FROM raw_meta_insights")["n"]:
        return {"connected": False, "ads": []}
    lo, hi = date_from or "2000-01-01", date_to or "2999-12-31"
    ads = q("""SELECT ad_id, arg_max(ad_name, date) AS ad_name, max(adset_id) AS adset_id, arg_max(adset_name, date) AS adset, max(campaign_id) AS campaign_id,
               arg_max(campaign_name, date) AS campaign, sum(spend) AS spend FROM raw_meta_insights WHERE date BETWEEN ? AND ? AND ad_id IS NOT NULL
               GROUP BY ad_id HAVING sum(spend) > 0 ORDER BY round(sum(spend), 2) DESC, ad_id""", [lo, hi])
    label = _labeller(_entities())
    days: dict = {}  # ad id -> {date -> counts}
    for a in ads:
        a["spend"] = round(float(a["spend"] or 0), 2)
        label(a)
        days[a["ad_id"]] = {}
    seen = []
    for r in q(f"SELECT ad_id, date, sum(reach) AS reach, {NUMBERS} FROM {_insights('date BETWEEN ? AND ? AND ad_id IS NOT NULL')} GROUP BY ad_id, date", [lo, hi]):
        if r["ad_id"] not in days:
            continue
        ad_id, d = r.pop("ad_id"), str(r.pop("date"))
        reach = int(round(float(r.pop("reach") or 0)))
        days[ad_id][d] = {**_clean(r), "reach": reach, **NOTHING}
        seen.append(d)
    ours = _ours(lo, hi, include_excluded, daily=True)
    for (ad_id, d), o in ours.items():
        if ad_id in days:
            days[ad_id].setdefault(d, {**{k: 0 for k in (*COLUMNS, *ACTIONS)}, "reach": 0}).update(o)  # a visit or order on a day without spend still shows
            seen.append(d)
    for a in ads:
        a["days"] = [{"date": d, **v} for d, v in sorted(days[a["ad_id"]].items())]
    return {"connected": True, "ads": ads, "types": TYPES, "from": date_from or min(seen, default=None), "to": date_to or max(seen, default=None)}
