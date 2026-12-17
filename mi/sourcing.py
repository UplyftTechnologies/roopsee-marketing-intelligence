"""Sourcing sheet: Source MRP, Sourcing price pp and Brand Sourcing for each product, filled from a sheet you pick (.csv or .xlsx).

The sheet's `Product UID` is matched to the product sheet's `Product-id`. A code that is not there but is there without its last number
(`RS/F/MA/BNCE/34/01/07` -> `RS/F/MA/BNCE/34/01`) goes to that product. Everything else is shown to the user, who maps or skips it; those choices are
remembered. A product that appears on several rows with different values is not filled until the user picks one.

The values live in the local `product_sourcing` table, which a rebuild never drops. Nothing is written to Supabase.
Brand Sourcing exists as a column but the import leaves it empty (for now).
Nothing is saved by a preview. Saving can be undone (the last import).
"""
import base64
import csv
import difflib
import io
import re
from collections import defaultdict
from datetime import datetime

from fastapi import HTTPException
from pydantic import BaseModel

from . import core
from .cache import changed
from .core import app, q
from .db import DB_LOCK
from .products import TEST_PRODUCT_ID

DDL = [
    """CREATE TABLE IF NOT EXISTS product_sourcing (product_id VARCHAR PRIMARY KEY, source_mrp DOUBLE, sourcing_price_pp DOUBLE, brand_sourcing VARCHAR,
       import_id BIGINT, updated_at TIMESTAMP)""",
    "CREATE TABLE IF NOT EXISTS sourcing_imports (import_id BIGINT PRIMARY KEY, saved_at TIMESTAMP, file VARCHAR, products INTEGER, added INTEGER, changed INTEGER, undone BOOLEAN)",
    """CREATE TABLE IF NOT EXISTS sourcing_undo (import_id BIGINT, product_id VARCHAR, had_row BOOLEAN, prev_source_mrp DOUBLE, prev_sourcing_price_pp DOUBLE,
       prev_import_id BIGINT, prev_updated_at TIMESTAMP, prev_brand_sourcing VARCHAR)""",
    "CREATE TABLE IF NOT EXISTS sourcing_aliases (uid VARCHAR PRIMARY KEY, product_id VARCHAR, saved_at TIMESTAMP)",  # product_id NULL = skip this code
]
MAX_BYTES = 8_000_000

# header (lower case, single spaces) -> what it is
UID = {"product uid", "roopsee id", "product id", "product-id", "uid", "roopsee uid"}
SOURCE_MRP = {"source mrp", "sourcing mrp"}
SOURCING_PP = {"sourcing price pp", "sourcing price", "source price pp", "sourcing price per piece"}
CONTEXT = {"name": {"product name", "name"}, "brand": {"brand"}, "date": {"procurement date"}, "unit": {"unit no.", "unit no"}}
BRAND_SOURCING = {"brand sourcing"}


def init(con) -> None:
    for ddl in DDL:
        con.execute(ddl)
    con.execute("ALTER TABLE sourcing_undo ADD COLUMN IF NOT EXISTS prev_brand_sourcing VARCHAR")  # added after the table was first made


def ensure() -> None:
    with DB_LOCK:
        cur = core.CON.cursor()
        try:
            init(cur)
        finally:
            cur.close()


def _x(sql: str, args=()) -> None:
    with DB_LOCK:
        cur = core.CON.cursor()
        try:
            cur.execute(sql, list(args))
        finally:
            cur.close()


# ---------------------------------------------------------------- reading the file
def _text_rows(raw: bytes) -> list[list[str]]:
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", errors="replace")  # a sheet saved by Excel on Windows
    first = text.split("\n", 1)[0]
    delimiter = max(";,\t", key=first.count)
    return [r for r in csv.reader(io.StringIO(text), delimiter=delimiter)]


def _xlsx_rows(raw: bytes) -> list[list]:
    from openpyxl import load_workbook
    try:
        ws = load_workbook(io.BytesIO(raw), read_only=True, data_only=True).worksheets[0]
    except Exception as e:
        raise HTTPException(400, f"This file could not be read as an Excel file ({str(e)[:80]}).")
    return [["" if c is None else c for c in row] for row in ws.iter_rows(values_only=True)]


def _number(v):
    """(value, ok): blank is (None, True); 'Rs 1,800.50' is (1800.5, True); text that is not a number is (None, False)."""
    if v is None:
        return None, True
    if isinstance(v, (int, float)):
        return float(v), True
    s = re.sub(r"(?i)rs\.?|₹|inr|,|\s", "", str(v))
    if not s:
        return None, True
    try:
        return float(s), True
    except ValueError:
        return None, False


def _header(h) -> str:
    return re.sub(r"\s+", " ", str(h or "").strip().lower())


def parse_sheet(name: str, data_b64: str) -> dict:
    """The sheet's rows: {uid, source_mrp, sourcing_pp, brand_sourcing, name, brand, date, unit, row}, and what was found.
    mode 'product': keyed by Product UID. mode 'brand': no Product UID, but a Brand column and Brand Sourcing (then `uid` is the brand)."""
    try:
        raw = base64.b64decode(data_b64, validate=False)
    except Exception:
        raise HTTPException(400, "The file could not be read.")
    if not raw or len(raw) > MAX_BYTES:
        raise HTTPException(400, "The file is empty or too large (the limit is 8 MB).")
    rows = _xlsx_rows(raw) if raw[:2] == b"PK" or name.lower().endswith((".xlsx", ".xlsm")) else _text_rows(raw)
    rows = [r for r in rows if any(str(c).strip() for c in r)]
    if not rows:
        raise HTTPException(400, "The file has no rows.")
    head = [_header(h) for h in rows[0]]
    found = ", ".join(str(h).strip() for h in rows[0] if str(h).strip())

    def col(names):
        return next((i for i, h in enumerate(head) if h in names), None)
    iu, im, ip, ibs, ib = col(UID), col(SOURCE_MRP), col(SOURCING_PP), col(BRAND_SOURCING), col(CONTEXT["brand"])
    mode = "product" if iu is not None else "brand" if ib is not None and ibs is not None else None
    if mode is None:
        raise HTTPException(400, f"Column not found: Product UID (or a Brand column together with Brand Sourcing). The first row has: {found}.")
    if mode == "brand":
        im = ip = None  # prices belong to a product, not to a brand
    if im is None and ip is None and ibs is None:
        raise HTTPException(400, f"None of Source MRP, Sourcing price pp or Brand Sourcing was found. The first row has: {found}.")
    key = iu if mode == "product" else ib
    ctx = {k: col(v) for k, v in CONTEXT.items()}
    out, bad, blank_uid = [], 0, 0
    for n, r in enumerate(rows[1:], 2):
        get = lambda i: (str(r[i]).strip() if i is not None and i < len(r) and r[i] is not None else "")  # noqa: E731
        uid = get(key)
        if not uid:
            blank_uid += 1
            continue
        m, ok1 = _number(r[im] if im is not None and im < len(r) else None)
        p, ok2 = _number(r[ip] if ip is not None and ip < len(r) else None)
        bad += (not ok1) + (not ok2)
        out.append({"row": n, "uid": uid, "source_mrp": m, "sourcing_pp": p, "brand_sourcing": get(ibs).replace("\n", " ") or None,
                    **{k: get(i).replace("\n", " ") for k, i in ctx.items()}})
    ignored = [str(rows[0][i]).strip() for i in ((col(SOURCE_MRP), col(SOURCING_PP)) if mode == "brand" else ()) if i is not None]
    cols = {"uid": str(rows[0][key]).strip(), "source_mrp": str(rows[0][im]).strip() if im is not None else None,
            "sourcing_pp": str(rows[0][ip]).strip() if ip is not None else None, "brand_sourcing": str(rows[0][ibs]).strip() if ibs is not None else None}
    return {"mode": mode, "rows": out, "bad_numbers": bad, "blank_uid": blank_uid, "ignored": ignored, "columns": cols}


# ---------------------------------------------------------------- matching
def _catalog() -> dict[str, dict]:
    rows = q("SELECT product_id, any_value(product_name) AS name, any_value(brand) AS brand FROM raw_catalog_master WHERE product_id IS NOT NULL AND product_id <> ? GROUP BY 1", [TEST_PRODUCT_ID])
    return {r["product_id"]: {"name": r["name"], "brand": r["brand"] or ""} for r in rows}


def _trim(uid: str) -> str:
    return "/".join(uid.split("/")[:-1])


def _brand_key(b: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(b).lower()).strip()


def _closest(uid: str, ids) -> list[str]:
    """Product ids of the same family (same code but for the last number), nearest number first. Only ever a suggestion."""
    base, n = _trim(uid), uid.count("/")
    last = uid.rsplit("/", 1)[-1]

    def gap(k):
        try:
            return abs(float(k.rsplit("/", 1)[-1]) - float(last))
        except ValueError:
            return 1e9
    return sorted((k for k in ids if k.count("/") == n and k.startswith(base + "/")), key=lambda k: (gap(k), k))[:4]


def saved_aliases() -> dict[str, str | None]:
    return {r["uid"]: r["product_id"] for r in q("SELECT uid, product_id FROM sourcing_aliases")}


def _count(n: int) -> str:
    return f"{n} product{'' if n == 1 else 's'}"


FIELDS = ("source_mrp", "sourcing_pp", "brand_sourcing")


def build_preview(parsed: dict, mapping: dict | None = None) -> dict:
    """What the sheet would do. `mapping` = codes (or brands) the user mapped to a product (or brand) or skipped (None) on this screen; remembered ones are used too."""
    ensure()
    cat = _catalog()
    names = {k: v["name"] for k, v in cat.items()}
    by_brand: dict[str, list] = defaultdict(list)  # brand mode: the products of each brand
    brand_names: dict[str, str] = {}
    for pid, c in cat.items():
        if c["brand"]:
            by_brand[_brand_key(c["brand"])].append(pid)
            brand_names.setdefault(_brand_key(c["brand"]), c["brand"])
    by_brand_mode = parsed["mode"] == "brand"
    lower = {k.lower(): k for k in cat}
    remembered = saved_aliases()
    alias = {**remembered, **(mapping or {})}
    by_product: dict[str, list] = defaultdict(list)
    attention: dict[str, dict] = {}
    empty = 0
    for r in parsed["rows"]:
        uid = r["uid"]
        if all(r[f] is None for f in FIELDS):
            empty += 1
            continue
        targets, how = [], None
        if by_brand_mode:
            if _brand_key(uid) in by_brand:
                targets, how = by_brand[_brand_key(uid)], "brand"
        elif uid in cat:
            targets, how = [uid], "exact"
        elif uid.lower() in lower:
            targets, how = [lower[uid.lower()]], "exact"
        elif _trim(uid) in cat:
            targets, how = [_trim(uid)], "trimmed"
        if not targets:
            a = attention.setdefault(uid, {"uid": uid, "rows": [], "suggestion": None, "alternatives": [], "choice": None, "remembered": False})
            a["rows"].append({k: r[k] for k in ("row", "name", "brand", "date", *FIELDS)})
            v = alias.get(uid, "-")
            ok = v is None or (_brand_key(v) in by_brand if by_brand_mode and v else v in cat)
            if uid in alias and ok:
                a["choice"] = v if v else "skip"
                a["remembered"] = uid in remembered and uid not in (mapping or {})
                if v is not None:
                    targets, how = (by_brand[_brand_key(v)] if by_brand_mode else [v]), "mapped"
        for t in targets:
            by_product[t].append({**r, "how": how})
    for a in attention.values():
        if by_brand_mode:
            near = difflib.get_close_matches(_brand_key(a["uid"]), list(by_brand), n=4, cutoff=0.8)
            a["alternatives"] = [{"product_id": brand_names[k], "name": _count(len(by_brand[k]))} for k in near]
        else:
            a["alternatives"] = [{"product_id": k, "name": names[k]} for k in _closest(a["uid"], cat)]
        a["suggestion"] = a["alternatives"][0] if a["alternatives"] else None
        a["name"] = next((x["name"] for x in a["rows"] if x["name"]), "")
        a["brand"] = next((x["brand"] for x in a["rows"] if x["brand"]), "")
    existing = {r["product_id"]: r for r in q("SELECT product_id, source_mrp, sourcing_price_pp, brand_sourcing FROM product_sourcing")}
    ready, choose = [], []
    for pid, rows in sorted(by_product.items(), key=lambda kv: names[kv[0]] or ""):
        ex = existing.get(pid)
        cur = {"source_mrp": ex["source_mrp"], "sourcing_pp": ex["sourcing_price_pp"], "brand_sourcing": ex["brand_sourcing"]} if ex else None
        combos: dict[tuple, list] = {}
        for r in rows:
            combos.setdefault(tuple(r[f] for f in FIELDS), []).append(r)
        info = {"product_id": pid, "name": names[pid], "existing": cur, "rows": len(rows), "trimmed": sorted({r["uid"] for r in rows if r["how"] == "trimmed"}),
                "mapped": sorted({r["uid"] for r in rows if r["how"] == "mapped"}), "brand": cat[pid]["brand"]}
        if len(combos) == 1:
            (vals,), = [combos]
            new = {f: (v if v is not None else (cur or {}).get(f)) for f, v in zip(FIELDS, vals)}
            info.update(new=new, change="new" if cur is None else "same" if new == cur else "changed")
            ready.append(info)
        else:
            def sort_key(kv):
                return tuple((v is None, v if v is not None else 0) if not isinstance(v, str) else (False, v) for v in kv[0])
            info["options"] = [{"i": i, **dict(zip(FIELDS, vals)), "rows": [{k: x[k] for k in ("uid", "date", "name", "row")} for x in xs]}
                               for i, (vals, xs) in enumerate(sorted(combos.items(), key=sort_key))]
            choose.append(info)
    catalog = ([{"product_id": brand_names[k], "name": _count(len(v))} for k, v in sorted(by_brand.items())] if by_brand_mode
               else [{"product_id": k, "name": v} for k, v in sorted(names.items(), key=lambda kv: kv[1] or "")])
    return {"mode": parsed["mode"], "rows": len(parsed["rows"]), "columns": parsed["columns"], "ignored": parsed["ignored"], "bad_numbers": parsed["bad_numbers"],
            "blank_uid": parsed["blank_uid"], "no_values": empty, "ready": ready, "choose": choose, "attention": sorted(attention.values(), key=lambda a: a["uid"]),
            "counts": {"products": len(by_product), "new": sum(1 for x in ready if x["change"] == "new"), "changed": sum(1 for x in ready if x["change"] == "changed"),
                       "same": sum(1 for x in ready if x["change"] == "same"), "choose": len(choose), "attention": len(attention),
                       "trimmed_rows": sum(len(x["trimmed"]) for x in ready + choose)},
            "catalog": catalog}


class SheetIn(BaseModel):
    file: str
    data: str  # the file, base64
    mapping: dict[str, str | None] = {}


class ApplyIn(SheetIn):
    picks: dict[str, int] = {}  # product id -> the option chosen for a product with different values on several rows


@app.post("/api/inventory/sourcing/preview")
def sourcing_preview(body: SheetIn):
    return build_preview(parse_sheet(body.file, body.data), body.mapping)


@app.post("/api/inventory/sourcing/apply")
def sourcing_apply(body: ApplyIn):
    """Save what the preview shows: the single-value products, and the multi-value ones the user picked. Remembers the user's mapping and skips."""
    pv = build_preview(parse_sheet(body.file, body.data), body.mapping)
    write = {x["product_id"]: x["new"] for x in pv["ready"] if x["change"] != "same"}
    unpicked = 0
    for x in pv["choose"]:
        i = body.picks.get(x["product_id"])
        opt = next((o for o in x["options"] if o["i"] == i), None)
        if opt is None:
            unpicked += 1
            continue
        cur = x["existing"] or {}
        new = {f: (opt[f] if opt[f] is not None else cur.get(f)) for f in FIELDS}
        if new != {f: cur.get(f) for f in FIELDS}:
            write[x["product_id"]] = new
    now = datetime.now()
    with DB_LOCK:
        cur = core.CON.cursor()
        try:
            init(cur)
            cur.execute("BEGIN TRANSACTION")
            try:
                imp = cur.execute("SELECT coalesce(max(import_id), 0) + 1 FROM sourcing_imports").fetchone()[0]
                added = changed_n = 0
                for pid, new in write.items():
                    old = cur.execute("SELECT source_mrp, sourcing_price_pp, import_id, updated_at, brand_sourcing FROM product_sourcing WHERE product_id = ?", [pid]).fetchone()
                    cur.execute("INSERT INTO sourcing_undo VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [imp, pid, old is not None, *(old if old else (None,) * 5)])
                    if old:
                        cur.execute("UPDATE product_sourcing SET source_mrp = ?, sourcing_price_pp = ?, brand_sourcing = ?, import_id = ?, updated_at = ? WHERE product_id = ?",
                                    [new["source_mrp"], new["sourcing_pp"], new["brand_sourcing"], imp, now, pid])
                        changed_n += 1
                    else:
                        cur.execute("INSERT INTO product_sourcing (product_id, source_mrp, sourcing_price_pp, brand_sourcing, import_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                                    [pid, new["source_mrp"], new["sourcing_pp"], new["brand_sourcing"], imp, now])
                        added += 1
                cur.execute("INSERT INTO sourcing_imports VALUES (?, ?, ?, ?, ?, ?, FALSE)", [imp, now, body.file[:200], len(write), added, changed_n])
                known = {c["product_id"] for c in pv["catalog"]}
                for uid, pid in body.mapping.items():  # the user's choices are kept for the next sheet
                    if pid is not None and pid not in known:
                        continue
                    cur.execute("INSERT INTO sourcing_aliases VALUES (?, ?, ?) ON CONFLICT (uid) DO UPDATE SET product_id = excluded.product_id, saved_at = excluded.saved_at", [uid, pid, now])
                cur.execute("COMMIT")
            except BaseException:
                cur.execute("ROLLBACK")
                raise
        finally:
            cur.close()
    changed()
    return {"import_id": imp, "saved": len(write), "added": added, "changed": changed_n, "not_picked": unpicked, "needs_attention": pv["counts"]["attention"]}


@app.get("/api/inventory/sourcing/status")
def sourcing_status():
    ensure()
    n = q("SELECT count(*) AS n, count(source_mrp) AS m, count(sourcing_price_pp) AS p, count(brand_sourcing) AS b FROM product_sourcing")[0]
    last = q("SELECT import_id, saved_at, file, products, added, changed FROM sourcing_imports WHERE NOT undone ORDER BY import_id DESC LIMIT 1")
    return {"products": n["n"], "with_source_mrp": n["m"], "with_sourcing_pp": n["p"], "with_brand_sourcing": n["b"], "last_import": last[0] if last else None}


@app.post("/api/inventory/sourcing/undo")
def sourcing_undo():
    """Put back what the last import that is not undone changed (values and products it added)."""
    ensure()
    last = q("SELECT import_id FROM sourcing_imports WHERE NOT undone ORDER BY import_id DESC LIMIT 1")
    if not last:
        raise HTTPException(409, "There is no import to undo.")
    imp = last[0]["import_id"]
    with DB_LOCK:
        cur = core.CON.cursor()
        try:
            cur.execute("BEGIN TRANSACTION")
            try:
                for pid, had, mrp, pp, pimp, pat, brand in cur.execute(
                        "SELECT product_id, had_row, prev_source_mrp, prev_sourcing_price_pp, prev_import_id, prev_updated_at, prev_brand_sourcing FROM sourcing_undo WHERE import_id = ?", [imp]).fetchall():
                    if had:
                        cur.execute("UPDATE product_sourcing SET source_mrp = ?, sourcing_price_pp = ?, brand_sourcing = ?, import_id = ?, updated_at = ? WHERE product_id = ?",
                                    [mrp, pp, brand, pimp, pat, pid])
                    else:
                        cur.execute("DELETE FROM product_sourcing WHERE product_id = ?", [pid])
                cur.execute("UPDATE sourcing_imports SET undone = TRUE WHERE import_id = ?", [imp])
                cur.execute("COMMIT")
            except BaseException:
                cur.execute("ROLLBACK")
                raise
        finally:
            cur.close()
    changed()
    return sourcing_status()
