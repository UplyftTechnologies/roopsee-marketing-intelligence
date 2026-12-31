"""Ingredient Intelligence: ingredients, products, the chips on the product page, gaps, and picture checks.

The page gets every product with its ingredients in one answer and slices it in the browser. Hand-made merges and the imported chip
workbook are kept in local tables a rebuild never drops. Nothing is written to Supabase.
"""
import base64
import difflib
import json
import re
import subprocess
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime

from fastapi import HTTPException
from pydantic import BaseModel

from . import chips, core, image_quality, image_store
from . import ingredient_names as names
from .cache import changed
from .config import ROOT
from .core import app, q
from .db import DB_LOCK
from .products import TEST_PRODUCT_ID

DDL = [
    "CREATE TABLE IF NOT EXISTS ingredient_merges (key VARCHAR PRIMARY KEY, raw VARCHAR, name VARCHAR, saved_at TIMESTAMP)",
    "CREATE TABLE IF NOT EXISTS pdp_chips (product_id VARCHAR PRIMARY KEY, content JSON, file VARCHAR, imported_at TIMESTAMP)",
]
MAX_WORKBOOK = 8_000_000
POSITIONS = ("primary", "secondary", "full")


MAKEUP_FACE = {"bb cream", "blush", "concealer", "face powder", "foundation"}
CARE_LIP_EYE = {"lip mask", "lip balm", "eye cream"}  # lip and eye products that are care, not makeup


def section(category: str | None, kind: str | None) -> str:
    """Skincare, Makeup or Hair: the product sheet has no such column, so it comes from the category and type."""
    category, kind = (category or "").strip().lower(), (kind or "").strip().lower()
    if category == "hair":
        return "Hair"
    if category in ("lip", "eye"):
        return "Skincare" if kind in CARE_LIP_EYE else "Makeup"
    return "Makeup" if category == "face" and kind in MAKEUP_FACE else "Skincare"


def init(con) -> None:
    for ddl in DDL:
        con.execute(ddl)
    if not con.execute("SELECT count(*) FROM pdp_chips").fetchone()[0] and chips.WORKBOOK.exists():
        try:
            _save_chips(con, chips.read_workbook(chips.WORKBOOK.read_bytes()), chips.WORKBOOK.name)
        except Exception as e:  # the page offers an upload; a bad file must not stop the dashboard
            print(f"chip workbook not imported: {e}", flush=True)


def _save_chips(con, records: list[dict], file: str) -> None:
    now = datetime.now()
    con.execute("BEGIN")
    try:
        con.execute("DELETE FROM pdp_chips")
        con.executemany("INSERT INTO pdp_chips VALUES (?, ?, ?, ?)", [[r["product_id"], json.dumps(r, ensure_ascii=False), file, now] for r in records])
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _write(fn) -> None:
    with DB_LOCK:
        cur = core.CON.cursor()
        try:
            fn(cur)
        finally:
            cur.close()


# ---------------------------------------------------------------- reading
def _catalog() -> list[dict]:
    if not q("SELECT 1 FROM information_schema.columns WHERE table_name = 'raw_catalog_master' AND column_name = 'ingredients'"):
        raise HTTPException(409, "The product sheet has not been pulled yet. Press Refresh (top right) once.")
    return [r for r in q("""SELECT product_id, any_value(product_name) AS name, any_value(brand) AS brand, any_value(category_l1) AS category,
            any_value(category_l2) AS type, any_value(selling_price) AS price, any_value(images) AS images, any_value(ingredients) AS ingredients,
            any_value(primary_ingredients) AS primary_ingredients, any_value(secondary_ingredients) AS secondary_ingredients,
            any_value(skin_type) AS skin_type, any_value(skin_concern) AS skin_concern
            FROM raw_catalog_master WHERE product_id IS NOT NULL GROUP BY 1 ORDER BY 2""") if r["product_id"].strip() != TEST_PRODUCT_ID]


def _chip_content() -> dict:
    return {r["product_id"]: json.loads(r["content"]) for r in q("SELECT product_id, content FROM pdp_chips")}


def _merges() -> dict:
    return {r["key"]: r["name"] for r in q("SELECT key, name FROM ingredient_merges")}


def product_ingredients(product: dict, content: dict | None, merges: dict) -> dict:
    """key -> {name, position, role, percent} for one product. Position is the strongest place the ingredient is named in."""
    out: dict = {}

    def add(raw, position, role=""):
        key, label = names.canonical(raw, merges)
        if not key:
            return
        percent = re.search(r"\d+(\.\d+)?\s*%", raw)
        item = out.setdefault(key, {"name": label, "position": position, "role": "", "percent": None, "listed": False})
        if POSITIONS.index(position) < POSITIONS.index(item["position"]):
            item["position"] = position
        item["role"] = item["role"] or role
        item["percent"] = item["percent"] or (percent.group(0) if percent else None)
        item["listed"] = item["listed"] or position == "full"

    for raw in names.split(product.get("ingredients")):
        add(raw, "full")
    for field, position in (("primary_ingredients", "primary"), ("secondary_ingredients", "secondary")):
        for raw in names.split(product.get(field)):
            add(raw, position)
    for item in chips.decode_ingredients((content or {}).get("ingredient_decoder")):
        add(item["name"], "secondary", item["role"])
    return out


def _words(value) -> list[str]:
    return list(dict.fromkeys(w.strip() for w in re.split(r"[,;|]", str(value or "")) if w.strip()))


def _demand(products: list[dict], date_from, date_to, include_excluded) -> dict:
    """product_id -> views, carts and units sold in the dates. Events name the product (and views carry its code in the page address)."""
    out = defaultdict(lambda: {"views": 0, "carts": 0, "units": 0})
    if not core.has_tables():
        return out
    by_name = {names.plain(p["name"] or ""): p["product_id"] for p in products}
    by_slug = {re.sub(r"[^a-z0-9]+", "-", p["product_id"].lower()).strip("-"): p["product_id"] for p in products}
    where, args = ["ts IS NOT NULL", "timezone('Asia/Kolkata', ts)::DATE BETWEEN ? AND ?"], [date_from or "2000-01-01", date_to or "2999-12-31"]
    if not include_excluded:
        where.append("NOT is_excluded")
    for r in q(f"""SELECT event_key, product_name, regexp_extract(coalesce(path, ''), '--(rs-[a-z0-9-]+)', 1) AS slug, count(DISTINCT session_id) AS n
                   FROM events_clean WHERE event_key IN ('product_view', 'add_to_cart') AND {' AND '.join(where)} GROUP BY 1, 2, 3""", args):
        pid = by_slug.get(r["slug"]) if r["event_key"] == "product_view" else None
        pid = pid or by_name.get(names.plain(r["product_name"] or ""))
        if pid:
            out[pid]["views" if r["event_key"] == "product_view" else "carts"] += r["n"]
    ex = "" if include_excluded else " AND NOT is_excluded"
    for r in q(f"""SELECT product_id, product_name, sum(qty) AS n FROM order_lines
                   WHERE is_valid{ex} AND date_ist BETWEEN ? AND ? GROUP BY 1, 2""", [date_from or "2000-01-01", date_to or "2999-12-31"]):
        pid = r["product_id"] if any(r["product_id"] == v for v in by_slug.values()) else by_name.get(names.plain(r["product_name"] or ""))
        if pid:
            out[pid]["units"] += int(r["n"] or 0)
    return out


def _gaps(products: list[dict], per_product: dict, contents: dict, ingredients: dict) -> list[dict]:
    """Things in the product data that look wrong or are missing."""
    out = []
    for p in products:
        pid, found, content = p["product_id"], per_product[p["product_id"]], contents.get(p["product_id"])

        def gap(kind, detail=""):
            out.append({"kind": kind, "product_id": pid, "detail": detail})

        listed = {k for k, v in found.items() if v["listed"]}
        if not listed:
            gap("No full ingredient list")
        if not content:
            gap("No product page chips")
        if listed:
            text = "".join(listed)
            # a hero is "in the list" when either name contains the other: "Rice Bran Water" vs "Oryza Sativa (Rice) Bran Water"
            raw = names.plain(p.get("ingredients") or "")
            missing = [v["name"] for k, v in found.items()
                       if v["position"] == "primary" and not v["listed"] and k not in raw and not any(k in other or other in k for other in listed) and k not in text]
            if missing:
                gap("Hero ingredient not in the full list", ", ".join(missing))
        if content:
            if content.get("fragrance_status", "").lower().startswith("fragrance-free") and "fragrance" in found:
                gap("Says fragrance-free but lists fragrance", content["fragrance_status"])
            risky = [v["name"] for v in found.values() if re.search(r"retin(ol|al|yl)|retinoid|salicylic", v["name"], re.I)]
            if content.get("pregnancy_safety") == "Safe" and risky:
                gap("Marked pregnancy-safe, check these", ", ".join(risky))
    return out


def _similar(ingredients: dict) -> list[dict]:
    """Pairs of names that are probably the same ingredient spelled differently. Numbers must match (PEG-10 is not PEG-100)."""
    buckets = defaultdict(list)
    for key in ingredients:
        if len(key) >= 6 and not key.startswith("ceramide"):  # Ceramide AP / NP are different
            buckets[(key[:3], tuple(re.findall(r"\d+", key)))].append(key)
    pairs = []
    for keys in buckets.values():
        for i, a in enumerate(sorted(keys)):
            for b in difflib.get_close_matches(a, sorted(keys)[i + 1:], n=2, cutoff=0.9):
                big, small = sorted((a, b), key=lambda k: -ingredients[k]["products"])
                pairs.append({"from": ingredients[small]["name"], "into": ingredients[big]["name"],
                              "from_products": ingredients[small]["products"], "into_products": ingredients[big]["products"]})
    return sorted(pairs, key=lambda x: -(x["from_products"] + x["into_products"]))[:150]


@app.get("/api/ingredients")
def ingredients_all(date_from: str | None = None, date_to: str | None = None, include_excluded: bool = False):
    catalog, contents, merges = _catalog(), _chip_content(), _merges()
    demand = _demand(catalog, date_from, date_to, include_excluded)
    spellings, roles, per_product = defaultdict(Counter), defaultdict(Counter), {}
    products = []
    for p in catalog:
        pid = p["product_id"]
        content = contents.get(pid)
        found = per_product[pid] = product_ingredients(p, content, merges)
        for key, item in found.items():
            spellings[key][item["name"]] += 1
            if item["role"]:
                roles[key][item["role"]] += 1
        images = image_store.image_urls(p["images"])
        products.append({
            "id": pid, "name": p["name"], "brand": p["brand"], "category": p["category"], "type": p["type"], "price": p["price"],
            "section": section(p["category"], p["type"]),
            "image": images[0] if images else None, "images": len(images), "has_chips": bool(content),
            "skin_types": _words(p["skin_type"]), "concerns": _words(p["skin_concern"]) or _words((content or {}).get("concerns")),
            "ings": {k: [POSITIONS.index(v["position"]), v["percent"]] for k, v in found.items()},
            **demand[pid],
        })
    ingredients = {}
    for key, seen in spellings.items():
        name = seen.most_common(1)[0][0]
        role = roles[key].most_common(1)[0][0] if roles[key] else ""
        ingredients[key] = {"name": name, "role": role, "group": names.group_from_role(role) if role else names.group_from_name(name),
                            "products": sum(seen.values())}
    merged = q("SELECT key, raw, name FROM ingredient_merges ORDER BY saved_at DESC")
    book = q("SELECT file, max(imported_at) AS imported_at, count(*) AS products FROM pdp_chips GROUP BY file")
    return {"ingredients": ingredients, "products": products, "gaps": _gaps(catalog, per_product, contents, ingredients),
            "similar": _similar(ingredients), "merges": merged, "workbook": book[0] if book else None}


def _picture_texts(urls: list[str]) -> list[dict]:
    """What has been read from each picture so far. status: ok (text may be empty), broken, refused or not read."""
    con = image_store.connect()
    try:
        found = {u: con.execute("SELECT status, note, text FROM texts WHERE url = ?", [u]).fetchone() for u in urls}
    finally:
        con.close()
    return [{"url": u, "status": r["status"] if r else "not read", "note": r["note"] if r else None, "text": (r["text"] or "") if r else ""} for u, r in found.items()]


@app.get("/api/ingredients/product")
def ingredients_product(product_id: str):
    product = next((p for p in _catalog() if p["product_id"] == product_id), None)
    if not product:
        raise HTTPException(404, "Product not found")
    content = _chip_content().get(product_id)
    full = names.split(product["ingredients"])
    urls = image_store.image_urls(product["images"])
    body = {"id": product_id, "images": urls, "pictures": _picture_texts(urls), "full_list": full, "content": None}
    if content:
        body["content"] = {
            "groups": chips.page_chips(content),
            "red_flags": chips.pipe_list(content.get("red_flags")),
            "buy_if": chips.pipe_list(content.get("buy_if")),
            "skip_reasons": [re.sub(r"^Skip if:\s*", "", x, flags=re.I) for x in chips.pipe_list(content.get("skip_reasons"))],
            "decoder": [{**i, "group": names.group_from_role(i["role"])} for i in chips.decode_ingredients(content.get("ingredient_decoder"))],
            "texture": content.get("texture"), "routine": [content.get("beginner_routine"), content.get("experienced_routine")],
            "pairs": chips.chip_list(content.get("pairs_well_with")), "avoid": chips.chip_list(content.get("avoid_pairing_with")),
            "timeline": chips.pipe_list(content.get("results_timeline")),
        }
    return body


# ---------------------------------------------------------------- edits
class Merge(BaseModel):
    source: str  # the name to fold away
    into: str    # the name to keep


@app.post("/api/ingredients/merge")
def merge(body: Merge):
    merges = _merges()
    source, _ = names.canonical(body.source, merges)
    into, label = names.canonical(body.into, merges)
    if not source or not into:
        raise HTTPException(400, "Both names are needed")
    if source == into:
        raise HTTPException(400, "These are already the same ingredient")
    shown = body.into.strip() if names.plain(body.into) == into else label
    _write(lambda c: c.execute("INSERT OR REPLACE INTO ingredient_merges VALUES (?, ?, ?, ?)", [source, body.source.strip(), shown, datetime.now()]))
    changed()
    return {"ok": True}


@app.delete("/api/ingredients/merge")
def unmerge(key: str):
    _write(lambda c: c.execute("DELETE FROM ingredient_merges WHERE key = ?", [key]))
    changed()
    return {"ok": True}


class Workbook(BaseModel):
    name: str
    data: str  # base64


@app.post("/api/ingredients/workbook")
def upload_workbook(body: Workbook):
    if len(body.data) > MAX_WORKBOOK * 4 // 3 + 8:
        raise HTTPException(413, "The file is over 8 MB")
    try:
        records = chips.read_workbook(base64.b64decode(body.data))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception:
        raise HTTPException(400, "That file could not be read as an .xlsx workbook")
    if not records:
        raise HTTPException(400, "The sheet has no products")
    _write(lambda c: _save_chips(c, records, body.name[:200]))
    changed()
    return {"products": len(records)}


# ---------------------------------------------------------------- pictures
_PROCESSES: dict = {}


def _running(name: str, row) -> bool:
    process = _PROCESSES.get(name)
    if process is not None and process.poll() is None:
        return True
    # started from a terminal: it reports progress as it goes
    return bool(row and row["message"] != "finished" and time.time() - row["updated"] < 90 and (process is None or process.pid != row["pid"]))


def _job_states(con) -> dict:
    out = {}
    for name in image_store.JOBS:
        row = con.execute("SELECT * FROM jobs WHERE name = ?", [name]).fetchone()
        process = _PROCESSES.get(name)
        failed = process is not None and process.poll() not in (None, 0)
        out[name] = {"install": image_store.install_hint(name), "running": _running(name, row), "done": row["done"] if row else 0, "total": row["total"] if row else 0,
                     "message": f"Stopped with an error. See data/image_{name}.log" if failed else row["message"] if row else ""}
    return out


@app.get("/api/ingredients/images")
def images_report():
    products = q("SELECT product_id, any_value(product_name) AS name, any_value(brand) AS brand, any_value(images) AS images, any_value(ingredients) AS ingredients "
                 "FROM raw_catalog_master WHERE product_id IS NOT NULL GROUP BY 1")
    con = image_store.connect()
    try:
        image_store.sync(con, [(p["product_id"], p["images"]) for p in products])
        quality = {r["url"]: dict(r) for r in con.execute("SELECT * FROM quality")}
        texts = {r["url"]: dict(r) for r in con.execute("SELECT * FROM texts")}
        listed = con.execute("SELECT * FROM images ORDER BY product_id, position").fetchall()
        jobs = _job_states(con)
    finally:
        con.close()
    by_id = {p["product_id"]: p for p in products}
    rows, seen = [], defaultdict(list)
    for item in listed:
        pid, url = item["product_id"], item["url"]
        check, text = quality.get(url), texts.get(url)
        found = image_quality.flags(check) if check else []
        if check and check["status"] == "ok":
            if any(image_quality.same_picture(check["phash"], h) for h in seen[pid]):
                found.append("duplicate")
            seen[pid].append(check["phash"])
        rows.append({
            "product_id": pid, "name": by_id[pid]["name"], "brand": by_id[pid]["brand"], "url": url, "position": item["position"],
            "status": check["status"] if check else "not checked", "note": check["note"] if check else None,
            "width": check["width"] if check else None, "height": check["height"] if check else None,
            "sharpness": round(check["sharpness"]) if check and check["sharpness"] is not None else None,
            "flags": found, "text": text["text"] if text and text["status"] == "ok" else None, "read": bool(text and text["status"] == "ok"),
        })
    return {"rows": rows, "jobs": jobs, "labels": image_quality.FLAG_LABELS}


@app.post("/api/ingredients/images/run")
def images_run(job: str, redo: bool = False):
    if job not in image_store.JOBS:
        raise HTTPException(400, "Unknown job")
    hint = image_store.install_hint(job)
    if hint:
        raise HTTPException(409, f"This computer does not have the picture libraries. Install them with: {hint}")
    con = image_store.connect()
    try:
        if _job_states(con)[job]["running"]:
            raise HTTPException(409, "That check is already running")
        image_store.progress(con, job, 0, 0, "starting")
    finally:
        con.close()
    module = "mi.image_quality" if job == "quality" else "mi.image_text"
    log = open(image_store.DATA_DIR / f"image_{job}.log", "w", encoding="utf-8")
    try:  # its own process: reading pictures is heavy and must not slow the dashboard
        _PROCESSES[job] = subprocess.Popen([sys.executable, "-m", module, *(["--redo"] if redo else [])], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
    finally:
        log.close()
    con = image_store.connect()
    try:
        row = con.execute("SELECT * FROM jobs WHERE name = ?", [job]).fetchone()
        if row and row["pid"] != _PROCESSES[job].pid and row["message"] == "starting":
            with con:
                con.execute("UPDATE jobs SET pid = ? WHERE name = ?", [_PROCESSES[job].pid, job])
    finally:
        con.close()
    return {"ok": True}
