"""Inventory: stock held, batches with their expiry, and the ledger of every purchase, sale and write-off (data: store_inventory,
inventory_batches and inventory_movements in Supabase, pulled by the refresh).

The tables point at products by the sheet row's number (master_products.id, kept here as raw_catalog_master.master_id).
Write-offs are recorded in the ledger as a sale whose source is "writeoff": they are shown on their own and never counted as sales.
"""
from .core import app, q
from .products import TEST_PRODUCT_ID, _image_url
from .sourcing import ensure

# What the page treats as low, expiring and selling. Change them here (the page reads them from the response).
INVENTORY_RULES = {"low_units": 2, "low_cover_days": 7, "expiry_days": 90, "sales_days": 30}
INVENTORY_MOVEMENT_LIMIT = 5000

_TODAY = "timezone('Asia/Kolkata', now())::DATE"

_CATALOG = """catalog AS (
  SELECT master_id AS pid, any_value(product_id) AS code, any_value(product_name) AS name, any_value(brand) AS brand, any_value(category_l1) AS category,
         any_value(category_l2) AS type, any_value(sku_size) AS size, any_value(selling_price) AS price, any_value(mrp) AS mrp, any_value(images) AS image
  FROM raw_catalog_master WHERE master_id IS NOT NULL GROUP BY 1
)"""


def _kind(row: dict) -> str:
    if row["source"] == "writeoff":
        return "Write-off"
    if row["type"] == "purchase":
        return "Purchase"
    if row["type"] == "sale":
        return {"website": "Website sale", "app": "App sale"}.get(row["source"], "Sale")
    return (row["type"] or "Other").capitalize()


def _status(row: dict) -> str:
    """The one reason that matters most: out of stock, then expiring, then low, then not selling, else fine."""
    if row["stock"] <= 0:
        return "out"
    if row["expired_units"] or row["expiring_units"]:
        return "expiring"
    if row["stock"] <= INVENTORY_RULES["low_units"] or (row["days_cover"] is not None and row["days_cover"] < INVENTORY_RULES["low_cover_days"]):
        return "low"
    if not row["sold"]:
        return "idle"
    return "ok"


@app.get("/api/inventory")
def inventory_report():
    ensure()  # the table of the sourcing sheet's values (Source MRP ...) exists
    s, b, m = INVENTORY_RULES["sales_days"], INVENTORY_RULES["expiry_days"], INVENTORY_MOVEMENT_LIMIT
    products = q(f"""
        WITH {_CATALOG},
        ids AS (SELECT product_id AS pid FROM raw_inventory_stock UNION SELECT product_id FROM raw_inventory_batches UNION SELECT product_id FROM raw_inventory_movements),
        stock AS (SELECT product_id AS pid, any_value(quantity) AS stock, any_value(updated_at) AS updated_at FROM raw_inventory_stock GROUP BY 1),
        bat AS (
          SELECT product_id AS pid, count(*) FILTER (WHERE quantity > 0) AS batches, coalesce(sum(quantity) FILTER (WHERE quantity > 0), 0) AS batch_units,
                 min(expiry_date) FILTER (WHERE quantity > 0) AS next_expiry, count(*) FILTER (WHERE quantity > 0 AND expiry_alert IS NOT NULL) AS near_batches,
                 coalesce(sum(quantity) FILTER (WHERE quantity > 0 AND expiry_date < {_TODAY}), 0) AS expired_units,
                 coalesce(sum(quantity) FILTER (WHERE quantity > 0 AND expiry_date >= {_TODAY} AND expiry_date <= {_TODAY} + {b}), 0) AS expiring_units,
                 coalesce(sum(quantity) FILTER (WHERE quantity > 0 AND expiry_date IS NULL), 0) AS undated_units
          FROM raw_inventory_batches GROUP BY 1
        ),
        mv AS (
          SELECT product_id AS pid,
                 coalesce(sum(quantity) FILTER (WHERE type = 'sale' AND source <> 'writeoff' AND created_at >= now() - INTERVAL {s} DAY), 0) AS sold,
                 coalesce(sum(quantity) FILTER (WHERE type = 'sale' AND source <> 'writeoff'), 0) AS sold_all,
                 coalesce(sum(quantity) FILTER (WHERE source = 'writeoff'), 0) AS written_off,
                 max(created_at) FILTER (WHERE type = 'purchase') AS last_purchase,
                 max(created_at) FILTER (WHERE type = 'sale' AND source <> 'writeoff') AS last_sale
          FROM raw_inventory_movements GROUP BY 1
        )
        SELECT i.pid AS inv_id, c.code AS product_id, coalesce(c.name, 'Product ' || i.pid) AS name, c.brand, c.category, c.type, c.size, c.price, c.mrp, c.image,
               coalesce(st.stock, 0) AS stock, st.updated_at, coalesce(bat.batches, 0) AS batches, coalesce(bat.batch_units, 0) AS batch_units,
               bat.next_expiry, coalesce(bat.near_batches, 0) AS near_batches, date_diff('day', {_TODAY}, bat.next_expiry) AS days_to_expiry,
               coalesce(bat.expired_units, 0) AS expired_units, coalesce(bat.expiring_units, 0) AS expiring_units, coalesce(bat.undated_units, 0) AS undated_units,
               coalesce(mv.sold, 0) AS sold, coalesce(mv.sold_all, 0) AS sold_all, coalesce(mv.written_off, 0) AS written_off, mv.last_purchase, mv.last_sale,
               c.pid IS NOT NULL AS in_catalog, ps.source_mrp, ps.sourcing_price_pp AS sourcing_pp, ps.brand_sourcing
        FROM ids i LEFT JOIN catalog c ON c.pid = i.pid LEFT JOIN product_sourcing ps ON ps.product_id = c.code LEFT JOIN stock st ON st.pid = i.pid LEFT JOIN bat ON bat.pid = i.pid LEFT JOIN mv ON mv.pid = i.pid
        WHERE coalesce(c.code, '') <> ?
        ORDER BY name""", [TEST_PRODUCT_ID])
    for r in products:
        r["image"] = _image_url(r["image"])
        r["days_cover"] = round(r["stock"] / (r["sold"] / INVENTORY_RULES["sales_days"]), 1) if r["sold"] and r["stock"] > 0 else None
        r["value"] = r["stock"] * r["price"] if r["price"] is not None and r["stock"] > 0 else 0
        r["mismatch"] = r["stock"] != r["batch_units"]
        r["status"] = _status(r)
    ids = {r["inv_id"] for r in products}

    batches = q(f"""
        WITH {_CATALOG}
        SELECT b.id, b.product_id AS inv_id, c.code AS product_id, coalesce(c.name, 'Product ' || b.product_id) AS name, c.brand, b.quantity, b.expiry_date,
               date_diff('day', {_TODAY}, b.expiry_date) AS days_to_expiry, b.expiry_alert, b.received_at, b.procured_on, b.barcode
        FROM raw_inventory_batches b LEFT JOIN catalog c ON c.pid = b.product_id
        ORDER BY b.expiry_date NULLS LAST, b.id""")
    batches = [r for r in batches if r["inv_id"] in ids]

    moves = q(f"""
        WITH {_CATALOG}
        SELECT x.id, x.product_id AS inv_id, c.code AS product_id, coalesce(c.name, 'Product ' || x.product_id) AS name, c.brand, x.type, x.source, x.quantity,
               x.stock_after, x.created_at, x.order_id, x.expiry_date, x.procured_on, x.barcode
        FROM raw_inventory_movements x LEFT JOIN catalog c ON c.pid = x.product_id
        ORDER BY x.created_at DESC, x.id DESC LIMIT {m}""")
    moves = [{**r, "kind": _kind(r)} for r in moves if r["inv_id"] in ids]
    total_moves = q("SELECT count(*) AS n FROM raw_inventory_movements")[0]["n"]

    in_stock = [r for r in products if r["stock"] > 0]
    kpis = {
        "products": len(products),
        "units": sum(r["stock"] for r in in_stock),
        "value": sum(r["value"] for r in in_stock),
        "out": sum(1 for r in products if r["stock"] <= 0),
        "low": sum(1 for r in products if r["status"] == "low"),
        "expiring": sum(1 for r in products if r["expiring_units"] or r["expired_units"]),
        "expiring_units": sum(r["expiring_units"] for r in products),
        "expired_units": sum(r["expired_units"] for r in products),
        "near": sum(1 for r in products if r["near_batches"]),
        "idle": sum(1 for r in in_stock if not r["sold"]),
        "mismatch": sum(1 for r in products if r["mismatch"]),
    }
    return {
        "rules": INVENTORY_RULES,
        "as_of": max((r["updated_at"] for r in products if r["updated_at"]), default=None),
        "catalog_linked": sum(1 for r in products if r["in_catalog"]),
        "kpis": kpis, "rows": products, "batches": batches, "movements": moves, "movements_total": total_moves,
    }
