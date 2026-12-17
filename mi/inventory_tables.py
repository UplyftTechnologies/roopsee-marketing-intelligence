"""Inventory tables, in the layout of the production exports (the prod_exports files), read from the local copy of Supabase.

Stock, Batches and Movements are the raw tables with the product's code, name and brand added. Purchases and Sales & write-offs are the movements joined
to the product sheet and to a batch. Unit Movements split every movement into one row per unit. Product sheet is the whole master_products sheet.

Each table is a list of (column header, SQL expression). The headers are the ones of the export files, so a file from here can stand in for one from production.
The same definitions feed the screen tabs (/api/inventory/table/<key>) and the Excel download (/api/inventory/export.xlsx).
"""
import io
import re
from datetime import date, datetime

from fastapi import HTTPException
from fastapi.responses import Response

from .core import app, q
from .products import TEST_PRODUCT_ID

_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
MAX_ROWS = 20000  # rows sent to the screen for one table; the Excel file is not cut

# One row per sheet row (the inventory tables point at products with master_products.id), the test product left out.
_SHEET = """m AS (
  SELECT * FROM raw_catalog_master WHERE master_id IS NOT NULL AND coalesce(product_id, '') <> '%s'
  QUALIFY row_number() OVER (PARTITION BY master_id ORDER BY product_id) = 1
)""" % TEST_PRODUCT_ID

# The batch a movement belongs to: the product's batch whose expiry date, procured date and barcode equal the ones the movement carries (a field the movement
# does not carry is not compared). Exactly one such batch, or none: when two fit, the movement is not tied to either. This reproduces production's
# purchase and sales exports row for row (tests/test_inventory_tables.py keeps a small copy of the rule).
_MOVES = """mv AS (
  SELECT x.*, (
    SELECT CASE WHEN count(*) = 1 THEN min(b.id) END FROM raw_inventory_batches b
    WHERE b.product_id = x.product_id
      AND (x.expiry_date IS NOT NULL OR x.procured_on IS NOT NULL OR nullif(x.barcode, '') IS NOT NULL)
      AND (x.expiry_date IS NULL OR b.expiry_date = x.expiry_date)
      AND (x.procured_on IS NULL OR b.procured_on = x.procured_on)
      AND (nullif(x.barcode, '') IS NULL OR b.barcode = x.barcode)
  ) AS batch_id
  FROM raw_inventory_movements x
)"""

_PRODUCT = [("Product-id", "m.product_id"), ("Product Name", "m.product_name"), ("Brand", "m.brand")]


def _movement_cols(*names):
    return [(n, f"mv.{n}") for n in names]


def _joined(*movement_cols):
    """Columns of Purchases / Sales & write-offs: the product sheet, the batch, then the movement."""
    return [
        ("master_data.Product-id", "m.product_id"), ("master_data.Product Name", "m.product_name"), ("master_data.Brand", "m.brand"),
        ("master_data.Category L1", "m.category_l1"), ("master_data.Category L2", "m.category_l2"), ("master_data.MRP", "m.mrp"),
        ("master_data.Selling Price", "m.selling_price"), ("master_data.SKU Size", "m.sku_size"), ("master_data.QT", "m.qt"), ("master_data.bar_code", "m.bar_code"),
        ("inventory_batches.id", "b.id"), ("inventory_batches.quantity", "b.quantity"),
        *((f"inventory_movements.{c}", f"mv.{c}") for c in movement_cols),
    ]


_MOVEMENT = ("id", "type", "quantity", "stock_after", "created_at", "source")
_SIGN = "CASE WHEN mv.type IN ('purchase', 'return') THEN 1 WHEN mv.type = 'sale' THEN -1 END"
_KIND = """CASE WHEN mv.source = 'writeoff' THEN 'Write-off' WHEN mv.type = 'purchase' THEN 'Purchase'
  WHEN mv.type = 'sale' AND mv.source = 'website' THEN 'Website sale' WHEN mv.type = 'sale' AND mv.source = 'app' THEN 'App sale'
  WHEN mv.type = 'sale' THEN 'Sale' WHEN mv.type = 'return' THEN 'Return' ELSE mv.type END"""

TABLES = {
    "stock": {
        "title": "Store inventory", "file": "StoreInventory", "with": [_SHEET],
        "from": "raw_inventory_stock s JOIN m ON m.master_id = s.product_id", "order": "s.product_id",
        "columns": [("product_id", "s.product_id"), *_PRODUCT, ("quantity", "s.quantity"), ("updated_at", "s.updated_at")],
    },
    "batches": {
        "title": "Inventory batches", "file": "InventoryBatches", "with": [_SHEET],
        "from": "raw_inventory_batches bt JOIN m ON m.master_id = bt.product_id", "order": "bt.id",
        "columns": [("id", "bt.id"), ("product_id", "bt.product_id"), *_PRODUCT, ("expiry_date", "bt.expiry_date"), ("quantity", "bt.quantity"),
                    ("received_at", "bt.received_at"), ("updated_at", "bt.updated_at"), ("procured_on", "bt.procured_on"), ("expiry_alert", "bt.expiry_alert"),
                    ("barcode", "bt.barcode")],
    },
    "movements": {
        "title": "Inventory movements", "file": "InventoryMovements", "with": [_SHEET],
        "from": "raw_inventory_movements mv JOIN m ON m.master_id = mv.product_id", "order": "mv.id",
        "columns": [("id", "mv.id"), ("product_id", "mv.product_id"), *_PRODUCT, ("type", "mv.type"), ("quantity", "mv.quantity"), ("stock_after", "mv.stock_after"),
                    ("created_at", "mv.created_at"), ("source", "mv.source"), ("order_id", "mv.order_id"), ("expiry_date", "mv.expiry_date"),
                    ("procured_on", "mv.procured_on"), ("barcode", "mv.barcode")],
    },
    "purchases": {
        "title": "Purchases", "file": "InventoryPurchaseMovements", "with": [_SHEET, _MOVES],
        "from": "mv JOIN m ON m.master_id = mv.product_id LEFT JOIN raw_inventory_batches b ON b.id = mv.batch_id", "where": "mv.type = 'purchase'", "order": "mv.id",
        "columns": _joined(*_MOVEMENT, "expiry_date", "procured_on"),
    },
    "sales": {
        "title": "Sales & write-offs", "file": "InventorySalesMovements", "with": [_SHEET, _MOVES],
        "from": "mv JOIN m ON m.master_id = mv.product_id LEFT JOIN raw_inventory_batches b ON b.id = mv.batch_id", "where": "mv.type <> 'purchase'", "order": "mv.id",
        "columns": _joined(*_MOVEMENT, "order_id", "expiry_date"),
    },
    "units": {  # every movement of N units becomes N rows of one unit, whatever the quantity
        "title": "Unit movements", "file": "InventoryUnitMovements", "with": [_SHEET],
        "from": f"""(SELECT mv.*, unnest(generate_series(1, mv.quantity)) AS unit_no FROM raw_inventory_movements mv WHERE mv.quantity > 0) mv
                    JOIN m ON m.master_id = mv.product_id""",
        "order": "mv.created_at, mv.id, mv.unit_no",
        "columns": [("unit_id", "mv.id || '-' || mv.unit_no"), ("movement_id", "mv.id"), ("unit_no", "mv.unit_no"), ("units_in_movement", "mv.quantity"),
                    ("product_id", "mv.product_id"), *_PRODUCT, ("type", "mv.type"), ("source", "mv.source"), ("kind", _KIND),
                    ("unit_change", _SIGN), ("stock_before", f"mv.stock_after - {_SIGN} * (mv.quantity - mv.unit_no + 1)"),
                    ("stock_after", f"mv.stock_after - {_SIGN} * (mv.quantity - mv.unit_no)"),
                    ("created_at", "mv.created_at"), ("order_id", "mv.order_id"), ("expiry_date", "mv.expiry_date"), ("procured_on", "mv.procured_on"),
                    ("barcode", "mv.barcode")],
    },
    "sheet": {
        "title": "Product sheet", "file": "MasterProductData", "with": [_SHEET], "from": "m", "order": "m.master_id",
        "columns": [("id", "m.master_id"), ("created_at", "m.sheet_created_at"), ("Product-id", "m.product_id"), ("Product Name", "m.product_name"), ("Brand", "m.brand"),
                    ("Category L1", "m.category_l1"), ("Category L2", "m.category_l2"), ("MRP", "m.mrp"), ("SKU Size", "m.sku_size"), ("QT", "m.qt"),
                    ("Skin Type", "m.skin_type"), ("Skin Concern", "m.skin_concern"), ("Product Link", "m.product_link"), ("Product Description", "m.description"),
                    ("Ingredients", "m.ingredients"), ("Primary Ingredients", "m.primary_ingredients"), ("Secondary Ingredients", "m.secondary_ingredients"),
                    ("Selling Price", "m.selling_price"), ("Rating", "m.rating"), ("Nykaa Price", "m.nykaa_price"), ("Tira Price", "m.tira_price"),
                    ("Broadway Price", "m.broadway_price"), ("Images", "m.images"), ("bar_code", "m.bar_code"), ("Expiry Date", "m.expiry_date")],
    },
}
ORDER = list(TABLES)
NEEDS = {"stock": "raw_inventory_stock", "batches": "raw_inventory_batches", "movements": "raw_inventory_movements", "purchases": "raw_inventory_movements",
         "sales": "raw_inventory_movements", "units": "raw_inventory_movements", "sheet": "raw_catalog_master"}


# The sourcing sheet's values (mi/sourcing.py), added after the export's own columns when asked for, to the tables that are about products.
SOURCING_COLUMNS = [("Source MRP", "ps.source_mrp"), ("Sourcing price pp", "ps.sourcing_price_pp"), ("Brand Sourcing", "ps.brand_sourcing")]
WITH_SOURCING = {"stock", "purchases", "sales", "units", "sheet"}


def columns_of(key: str, sourcing: bool = False) -> list[tuple[str, str]]:
    return TABLES[key]["columns"] + (SOURCING_COLUMNS if sourcing and key in WITH_SOURCING else [])


def table_sql(key: str, limit: int | None = None, sourcing: bool = False) -> str:
    t = TABLES[key]
    add = sourcing and key in WITH_SOURCING
    cols = ", ".join(f'{expr} AS "{name}"' for name, expr in columns_of(key, sourcing))
    sql = f"WITH {', '.join(t['with'])} SELECT {cols} FROM {t['from']}" + (" LEFT JOIN product_sourcing ps ON ps.product_id = m.product_id" if add else "")
    if t.get("where"):
        sql += f" WHERE {t['where']}"
    sql += f" ORDER BY {t['order']}"
    return sql + (f" LIMIT {int(limit)}" if limit else "")


def read_table(key: str, limit: int | None = None, sourcing: bool = False) -> list[dict]:
    if key not in TABLES:
        raise HTTPException(404, f"No inventory table called {key!r}")
    if sourcing:
        from .sourcing import ensure
        ensure()
    return q(table_sql(key, limit, sourcing))


@app.get("/api/inventory/table/{key}")
def inventory_table(key: str, sourcing: bool = False):
    """One table of the Inventory page: its columns (the export headers) and rows, up to MAX_ROWS. sourcing = add Source MRP, Sourcing price pp and Brand Sourcing."""
    if key not in TABLES:
        raise HTTPException(404, f"No inventory table called {key!r}")
    rows = read_table(key, MAX_ROWS + 1, sourcing)
    return {"key": key, "title": TABLES[key]["title"], "file": TABLES[key]["file"], "columns": [c for c, _ in columns_of(key, sourcing)],
            "rows": rows[:MAX_ROWS], "truncated": len(rows) > MAX_ROWS}


# ---------------------------------------------------------------- Excel
def _cell(v):
    """A value Excel can hold: no time zone (shown in India time, as on screen), whole numbers as integers."""
    if isinstance(v, datetime):
        return v.replace(tzinfo=None)
    if isinstance(v, float) and v.is_integer() and abs(v) < 1e15:
        return int(v)
    if isinstance(v, str):
        return _CONTROL.sub("", v)  # a control character in text (pasted into a description) would make Excel refuse the file
    return v


def _sheet_name(title: str, used: set) -> str:
    name = "".join(c for c in title if c not in '[]:*?/\\')[:31]
    while name in used:
        name = name[:28] + "_2"
    used.add(name)
    return name


def build_workbook(keys: list[str], sourcing: bool = False) -> bytes:
    """One workbook, one sheet per table: bold frozen header, filters, real dates and numbers, widths to fit."""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter
    wb = Workbook()
    wb.remove(wb.active)
    used: set = set()
    for key in keys:
        rows = read_table(key, sourcing=sourcing)
        cols = [c for c, _ in columns_of(key, sourcing)]
        ws = wb.create_sheet(_sheet_name(TABLES[key]["title"], used))
        ws.append(cols)
        for r in rows:
            ws.append([_cell(r[c]) for c in cols])
        for cell in ws[1]:
            cell.font = Font(bold=True)
            cell.fill = PatternFill("solid", fgColor="E8EEF5")
        ws.freeze_panes = "A2"
        if rows:
            ws.auto_filter.ref = ws.dimensions
        for i, c in enumerate(cols, 1):
            width = max([len(str(c))] + [len(str(_cell(r[c]))) for r in rows[:300] if r[c] is not None])
            ws.column_dimensions[get_column_letter(i)].width = min(max(width + 2, 8), 60)
        for row in ws.iter_rows(min_row=2):
            for cell in row:
                if isinstance(cell.value, datetime):
                    cell.number_format = "yyyy-mm-dd hh:mm:ss"
                elif isinstance(cell.value, date):
                    cell.number_format = "yyyy-mm-dd"
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


@app.get("/api/inventory/export.xlsx")
def inventory_export(tables: str = "", sourcing: bool = False):
    """The tables as one Excel workbook (all of them, or the comma-separated keys asked for), whole and not filtered. sourcing = with the three sourcing columns."""
    keys = [k for k in (tables.split(",") if tables else ORDER) if k]
    bad = [k for k in keys if k not in TABLES]
    if bad or not keys:
        raise HTTPException(400, f"Unknown inventory table: {', '.join(bad) or '(none asked for)'}")
    name = TABLES[keys[0]]["file"] if len(keys) == 1 else "RoopseeInventory"
    return Response(build_workbook(keys, sourcing), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{name}-{datetime.now():%Y-%m-%d}.xlsx"'})
