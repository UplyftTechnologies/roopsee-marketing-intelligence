"""Merchant Center's market reports: popular products and brands, and competitors (data: Google, through mi/gmc.py).

Unlike the other Merchant Center pages these are asked from Google when they are opened, so any category or week can be chosen without
storing it all. mi/cache.py keeps a good answer for a few minutes; errors are not kept.
"""
import re
from datetime import date, datetime, timedelta

from fastapi import HTTPException

from . import gmc
from .core import app, one
from .merchant import _catalogue
from .prices import price_catalogue

# Google's product category numbers (https://www.google.com/basepages/producttype/taxonomy-with-ids.en-US.txt)
CATEGORIES = [(473, "Cosmetics"), (567, "Skin Care"), (477, "Makeup"), (474, "Bath & Body"), (486, "Hair Care"), (2915, "Personal Care"), (469, "Health & Beauty")]
DEFAULT_CATEGORY = 473
WEEKS = 12
TOP = 500
SOURCES = {"ADS": "ADS", "ORGANIC": "ORGANIC"}


def _client() -> gmc.GmcClient:
    if not gmc.configured():
        raise HTTPException(400, "Merchant Center is not set up")
    try:
        return gmc.GmcClient()
    except gmc.GmcError as e:
        raise HTTPException(502, str(e))


def _search(client, query: str, key: str, size: int) -> list[dict]:
    """One page of rows, as the dicts under `key`."""
    try:
        return [r.get(key) or {} for r in client.search(query, page_size=size, one_page=True)]
    except gmc.GmcError as e:
        raise HTTPException(502, str(e))


def _day(d: dict) -> date:
    return date(d["year"], d["month"], d["day"])


def _category(category: int) -> int:
    if category not in dict(CATEGORIES):
        raise HTTPException(400, "unknown category")
    return category


def _country() -> str:
    """The country most of the clicks come from."""
    row = one("SELECT country FROM raw_gmc_performance WHERE country IS NOT NULL AND country <> 'ZZ' GROUP BY 1 ORDER BY sum(clicks) DESC LIMIT 1")
    return row.get("country") if re.fullmatch(r"[A-Z]{2}", row.get("country") or "") else "IN"


def _barcode(v) -> str:
    return re.sub(r"\D", "", str(v or "")).lstrip("0")  # Google pads codes with zeros


def _by_barcode() -> dict:
    """Barcode -> the catalogue product that has it."""
    try:
        rows = price_catalogue()
    except HTTPException:
        return {}
    cat = _catalogue()
    return {code: cat.get(r["product_id"].strip().lower()) for r in rows if (code := _barcode(r["barcode"]))}


def _status(row: dict) -> str:
    """As Merchant Center words it: your product, out of stock, a product you could add from a brand you sell, or from a brand you do not."""
    own = row.get("inventoryStatus")
    if own == "IN_STOCK":
        return "yours"
    if own == "OUT_OF_STOCK":
        return "out"
    return "product" if row.get("brandInventoryStatus") in ("IN_STOCK", "OUT_OF_STOCK") else "brand"


def _rank(row: dict) -> dict:
    rank, before = int(row["rank"]), int(row.get("previousRank") or 0)
    return {"rank": rank, "previous_rank": before or None, "change": before - rank if before else None,
            "demand": row.get("relativeDemand"), "demand_change": row.get("relativeDemandChange")}


@app.get("/api/gmc/popular")
def gmc_popular(kind: str = "products", category: int = DEFAULT_CATEGORY, week: str | None = None):
    """Google's best sellers for a week (the latest when none is given): kind = products or brands."""
    category = _category(category)
    try:
        chosen = date.fromisoformat(week) if week else None
    except ValueError:
        raise HTTPException(400, "week must be YYYY-MM-DD")
    country, brands = _country(), kind == "brands"
    view, key = ("best_sellers_brand_view", "bestSellersBrandView") if brands else ("best_sellers_product_cluster_view", "bestSellersProductClusterView")
    fields = "rank, previous_rank, relative_demand, relative_demand_change, " + ("brand" if brands else "title, brand, inventory_status, brand_inventory_status, variant_gtins")
    where = f"report_granularity = 'WEEKLY' AND report_country_code = '{country}' AND report_category_id = {category}"
    if chosen:
        where += f" AND report_date = '{chosen}'"
    client = _client()
    found = _search(client, f"SELECT report_date, report_granularity, report_country_code, report_category_id, {fields} FROM {view} WHERE {where} ORDER BY rank", key, TOP)
    shown = _day(found[0]["reportDate"]) if found else chosen
    latest = shown if not chosen else None
    if chosen:  # the weeks to choose from always count back from the newest one
        top = _search(client, f"SELECT report_date, report_granularity, report_country_code, report_category_id, rank FROM {view} "
                              f"WHERE report_granularity = 'WEEKLY' AND report_country_code = '{country}' AND report_category_id = {category} AND rank = 1", key, 1)
        latest = _day(top[0]["reportDate"]) if top else chosen
    if brands:
        sold = {c["brand"].strip().lower() for c in _catalogue().values() if c["brand"]}
        rows = [{**_rank(r), "brand": r.get("brand") or "(not set)", "yours": (r.get("brand") or "").strip().lower() in sold} for r in found]
    else:
        codes = _by_barcode()
        rows = []
        for r in found:
            mine = next((codes[c] for g in r.get("variantGtins") or [] if (c := _barcode(g)) in codes and codes[c]), None) or {}
            rows.append({**_rank(r), "title": r.get("title"), "brand": r.get("brand"), "status": _status(r),
                         "image": mine.get("image"), "link": mine.get("link"), "id": mine.get("product_id")})
    return {"country": country, "category": category, "categories": [{"id": i, "name": n} for i, n in CATEGORIES], "week": shown,
            "weeks": [latest - timedelta(days=7 * i) for i in range(WEEKS)] if latest else [], "rows": rows}


@app.get("/api/gmc/competitors")
def gmc_competitors(category: int = DEFAULT_CATEGORY, traffic: str | None = None, date_from: str | None = None, date_to: str | None = None):
    """Who shows up beside you on Google: traffic = ADS, ORGANIC or empty for all. Without dates: the last 28 days."""
    category = _category(category)
    yesterday = datetime.now(gmc.IST).date() - timedelta(days=1)
    try:
        end = min(date.fromisoformat(date_to), yesterday) if date_to else yesterday
        start = min(date.fromisoformat(date_from), end) if date_from else end - timedelta(days=27)
    except ValueError:
        raise HTTPException(400, "dates must be YYYY-MM-DD")
    country, source = _country(), SOURCES.get(traffic or "", "ALL")
    where = f"date BETWEEN '{start}' AND '{end}' AND report_country_code = '{country}' AND report_category_id = {category} AND traffic_source = '{source}'"
    base = "report_country_code, report_category_id, traffic_source"
    rank = f"{base}, domain, is_your_domain, rank, ads_organic_ratio, page_overlap_rate, higher_position_rate"
    client = _client()

    def listed(view: str, key: str, extra: str = "") -> list[dict]:
        return [{"domain": r.get("domain"), "you": bool(r.get("isYourDomain")), "rank": int(r["rank"]), "ads_organic_ratio": r.get("adsOrganicRatio"),
                 "page_overlap": r.get("pageOverlapRate"), "higher_position": r.get("higherPositionRate"), "relative_visibility": r.get("relativeVisibility")}
                for r in _search(client, f"SELECT {rank}{extra} FROM {view} WHERE {where} ORDER BY rank", key, 100)]

    similar = listed("competitive_visibility_competitor_view", "competitiveVisibilityCompetitorView", ", relative_visibility")
    top = listed("competitive_visibility_top_merchant_view", "competitiveVisibilityTopMerchantView")
    trend = [{"date": _day(r["date"]), "you": r.get("yourDomainVisibilityTrend"), "category": r.get("categoryBenchmarkVisibilityTrend")}
             for r in _search(client, f"SELECT date, {base}, your_domain_visibility_trend, category_benchmark_visibility_trend "
                                      f"FROM competitive_visibility_benchmark_view WHERE {where} ORDER BY date", "competitiveVisibilityBenchmarkView", 1000)]
    return {"country": country, "category": category, "categories": [{"id": i, "name": n} for i, n in CATEGORIES], "from": start, "to": end,
            "similar": similar, "top": top, "trend": trend}
