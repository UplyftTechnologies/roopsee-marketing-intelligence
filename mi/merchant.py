"""Merchant Center page: Google clicks compared with the same number of days before, price benchmarks and product status (data: mi/gmc.py).

Google writes product ids in lower case; the catalogue has them in capitals, so the two are always matched ignoring case.
Product photos, names and types come from the catalogue.
"""
from datetime import date, timedelta

from fastapi import HTTPException

from . import core, gmc
from .config import ROOT
from .core import JOB, _run_job, app, one, q
from .prices import price_catalogue
from .products import _image_url

NOT_LISTED = "Not in catalogue"
SUMS = ("coalesce(sum(clicks) FILTER (WHERE date >= ?), 0) AS clicks, coalesce(sum(clicks) FILTER (WHERE date < ?), 0) AS prev_clicks, "
        "coalesce(sum(impressions) FILTER (WHERE date >= ?), 0) AS impressions, coalesce(sum(impressions) FILTER (WHERE date < ?), 0) AS prev_impressions")


@app.get("/api/gmc/status")
def gmc_status():
    s = gmc.settings()
    kv = {}
    if q("SELECT 1 FROM information_schema.tables WHERE table_name = 'etl_meta'"):
        kv = {r["k"]: r["v"] for r in q("SELECT k, v FROM etl_meta WHERE k IN ('gmc_last_sync', 'gmc_last_error')")}
    d = one("SELECT count(*) AS n, min(date) AS first_day, max(date) AS last_day FROM raw_gmc_performance")
    key = s["key"]
    return {"configured": gmc.configured(), "account_id": s["account"], "key_found": key.is_file(),
            "key_file": str(key.relative_to(ROOT) if key.is_relative_to(ROOT) else key), "service_account": gmc.service_email(),
            "rows": d["n"], "first_day": d["first_day"], "last_day": d["last_day"],
            "last_sync": kv.get("gmc_last_sync"), "last_error": kv.get("gmc_last_error")}


@app.post("/api/gmc/sync")
def gmc_sync(full: bool = False):
    if not gmc.configured():
        raise HTTPException(400, "Merchant Center is not set up: GMC_ACCOUNT_ID in .env and the service account key file are needed")

    def fn():
        JOB["message"] = "pulling Merchant Center"
        try:
            gmc.sync(core.CON.cursor(), full=full)
        except Exception as e:
            gmc.record_error(core.CON.cursor(), e)
            raise
    _run_job("gmc-sync", fn)
    return JOB


def _catalogue() -> dict:
    """Product id in lower case -> what the catalogue says about it. Empty when the product sheet has not been pulled."""
    try:
        rows = price_catalogue()
    except HTTPException:
        return {}
    return {r["product_id"].strip().lower(): {"product_id": r["product_id"].strip(), "name": r["name"], "brand": r["brand"], "type": r["type"],
                                              "link": r["link"], "image": _image_url(r["image"])} for r in rows}


def _period(date_from: str | None, date_to: str | None, traffic: str | None) -> dict | None:
    """The chosen days (kept inside the data), the same number of days before, and the WHERE clause covering both."""
    have = one("SELECT min(date) AS first, max(date) AS last FROM raw_gmc_performance")
    if not have.get("last"):
        return None
    try:
        end = min(date.fromisoformat(date_to), have["last"]) if date_to else have["last"]  # days without data yet would skew the comparison
        start = date.fromisoformat(date_from) if date_from else have["first"]
    except ValueError:
        raise HTTPException(400, "dates must be YYYY-MM-DD")
    start = min(max(start, have["first"]), end)  # days before the first pull are not part of the period
    days = (end - start).days + 1
    prev_start = start - timedelta(days=days)
    where, args = "date BETWEEN ? AND ?", [prev_start, end]
    if traffic in ("ADS", "ORGANIC"):
        where += " AND marketing_method = ?"
        args.append(traffic)
    return {"start": start, "end": end, "days": days, "prev_start": prev_start, "prev_end": start - timedelta(days=1), "where": where, "args": args,
            "first": have["first"], "last": have["last"]}


def _grouped(p: dict, key: str, label: str) -> list[dict]:
    return q(f"""SELECT {key} AS key, coalesce(arg_max({label}, date), {key}) AS name, {SUMS} FROM raw_gmc_performance WHERE {p['where']}
                 GROUP BY 1 HAVING sum(clicks) > 0 ORDER BY clicks DESC, prev_clicks DESC, key""", [p["start"]] * 4 + p["args"])


@app.get("/api/gmc/report")
def gmc_report(date_from: str | None = None, date_to: str | None = None, traffic: str | None = None):
    """traffic = ADS (ads), ORGANIC (free listings) or empty for all. Without dates: everything that has been pulled."""
    p = _period(date_from, date_to, traffic)
    if not p:
        return {"ready": False}
    start, where, args = p["start"], p["where"], p["args"]
    totals = one(f"SELECT {SUMS} FROM raw_gmc_performance WHERE {where}", [start] * 4 + args)
    totals.update(one(f"""SELECT count(DISTINCT lower(offer_id)) FILTER (WHERE date >= ? AND clicks > 0) AS products,
                          count(DISTINCT lower(offer_id)) FILTER (WHERE date < ? AND clicks > 0) AS prev_products
                          FROM raw_gmc_performance WHERE {where}""", [start, start, *args]))

    days = {r["date"]: r for r in q(f"""SELECT date,
                coalesce(sum(clicks) FILTER (WHERE marketing_method = 'ADS'), 0) AS ads_clicks,
                coalesce(sum(clicks) FILTER (WHERE marketing_method IS DISTINCT FROM 'ADS'), 0) AS free_clicks,
                coalesce(sum(impressions) FILTER (WHERE marketing_method = 'ADS'), 0) AS ads_impressions,
                coalesce(sum(impressions) FILTER (WHERE marketing_method IS DISTINCT FROM 'ADS'), 0) AS free_impressions
              FROM raw_gmc_performance WHERE {where} AND date >= ? GROUP BY 1""", [*args, start])}
    empty = {"ads_clicks": 0, "free_clicks": 0, "ads_impressions": 0, "free_impressions": 0}
    daily = [days.get(d) or {"date": d, **empty} for d in (start + timedelta(days=i) for i in range(p["days"]))]

    cat = _catalogue()
    products = _grouped(p, "lower(coalesce(offer_id, '(not set)'))", "title")
    for r in products:
        c = cat.get(r["key"]) or {}
        r.update(id=c.get("product_id") or r["key"], name=c.get("name") or r["name"], brand=c.get("brand"), type=c.get("type") or NOT_LISTED,
                 image=c.get("image"), link=c.get("link"))
    types = {}
    for r in products:
        t = types.setdefault(r["type"], {"key": r["type"], "name": r["type"], "clicks": 0, "prev_clicks": 0, "impressions": 0, "prev_impressions": 0})
        for f in ("clicks", "prev_clicks", "impressions", "prev_impressions"):
            t[f] += r[f]
    brands = _grouped(p, "coalesce(nullif(lower(trim(brand)), ''), '(not set)')", "brand")
    spelling = {c["brand"].strip().lower(): c["brand"].strip() for c in cat.values() if c["brand"]}  # Google writes brands in lower case too
    for r in brands:
        r["name"] = spelling.get(r["key"], r["name"])
    categories = _grouped(p, "coalesce(nullif(trim(category), ''), '(not set)')", "category")
    countries = _grouped(p, "coalesce(nullif(country, ''), 'ZZ')", "country")
    return {"ready": True, "from": start, "to": p["end"], "prev_from": p["prev_start"], "prev_to": p["prev_end"], "data_from": p["first"], "data_to": p["last"],
            "prev_partial": p["prev_start"] < p["first"], "totals": totals, "daily": daily, "products": products,
            "brands": brands, "categories": categories, "countries": countries,
            "types": sorted(types.values(), key=lambda t: (-t["clicks"], -t["prev_clicks"], t["key"]))}


@app.get("/api/gmc/products")
def gmc_products(date_from: str | None = None, date_to: str | None = None, traffic: str | None = None):
    """Every product Google holds now: status, stock, its price against the benchmark, and its clicks in the chosen days."""
    items = {r["key"]: r for r in q("""SELECT lower(offer_id) AS key, any_value(title) AS title, any_value(brand) AS brand,
                 arg_min(status, CASE status WHEN 'NOT_ELIGIBLE_OR_DISAPPROVED' THEN 0 WHEN 'PENDING' THEN 1 WHEN 'ELIGIBLE_LIMITED' THEN 2 ELSE 3 END) AS status,
                 any_value(click_potential) AS click_potential, any_value(availability) AS availability, any_value(price) AS price,
                 string_agg(DISTINCT issues, '; ') AS issues
               FROM raw_gmc_products WHERE offer_id IS NOT NULL GROUP BY 1""")}
    for r in q("""SELECT lower(offer_id) AS key, any_value(price) AS price, any_value(benchmark) AS benchmark
                  FROM raw_gmc_prices WHERE offer_id IS NOT NULL AND benchmark > 0 AND price > 0 GROUP BY 1"""):
        items.setdefault(r["key"], {"key": r["key"], "status": None}).update(price=r["price"], benchmark=r["benchmark"])
    if not items:
        return {"ready": False, "rows": []}

    p = _period(date_from, date_to, traffic)
    clicks = {}
    if p:
        clicks = {r["key"]: r for r in q(f"""SELECT lower(offer_id) AS key, sum(clicks) AS clicks, sum(impressions) AS impressions FROM raw_gmc_performance
                                            WHERE {p['where']} AND date >= ? AND offer_id IS NOT NULL GROUP BY 1""", [*p["args"], p["start"]])}
    cat = _catalogue()
    rows = []
    for key, r in items.items():
        c, n = cat.get(key) or {}, clicks.get(key) or {}
        price, bench = r.get("price"), r.get("benchmark")
        rows.append({"key": key, "id": c.get("product_id") or key, "name": c.get("name") or r.get("title") or key, "brand": c.get("brand") or r.get("brand"),
                     "type": c.get("type"), "image": c.get("image"), "link": c.get("link"), "status": r.get("status"), "click_potential": r.get("click_potential"),
                     "availability": r.get("availability"), "issues": r.get("issues"), "price": price, "benchmark": bench,
                     "gap": price - bench if bench else None, "gap_share": price / bench - 1 if bench else None,
                     "clicks": n.get("clicks") or 0, "impressions": n.get("impressions") or 0})
    rows.sort(key=lambda r: (-r["clicks"], -r["impressions"], r["key"]))
    return {"ready": True, "rows": rows}
