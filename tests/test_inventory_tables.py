"""Offline checks for the Inventory page's export-layout tables, Unit movements and the Excel file (made-up rows, nothing reaches Supabase).

Run:  .venv/Scripts/python -m unittest tests.test_inventory_tables -v
"""
import io
import unittest
from unittest.mock import patch

import duckdb
from fastapi import HTTPException

from mi import core, extract, inventory_tables as it
from mi.db import init_raw
from mi.products import TEST_PRODUCT_ID

NOW = "2026-12-01T10:00:00+05:30"
CATALOG = [
    {"master_id": 1, "product_id": "p-a", "product_name": "Cream", "brand": "Roopsee", "category_l1": "Face", "mrp": 500, "selling_price": 450, "bar_code": "111", "skin_type": "Dry"},
    {"master_id": 2, "product_id": "p-b", "product_name": "Serum", "brand": "Other", "category_l1": "Face", "mrp": 800, "selling_price": 700},
    {"master_id": 3, "product_id": TEST_PRODUCT_ID, "product_name": "Checkout test", "selling_price": 1},
]
STOCK = [{"product_id": 1, "quantity": 3, "updated_at": NOW}, {"product_id": 2, "quantity": 1, "updated_at": NOW}, {"product_id": 3, "quantity": 9, "updated_at": NOW}]
BATCHES = [
    {"id": 10, "product_id": 1, "expiry_date": "2028-01-01", "quantity": 4, "procured_on": "2026-11-01", "barcode": "111"},
    {"id": 11, "product_id": 1, "expiry_date": "2028-01-01", "quantity": 1, "procured_on": "2026-11-20", "barcode": "111"},   # same expiry, other procured date
    {"id": 12, "product_id": 2, "expiry_date": "2029-05-01", "quantity": 1, "procured_on": "2026-11-05", "barcode": None},
    {"id": 13, "product_id": 3, "expiry_date": "2029-05-01", "quantity": 9, "procured_on": "2026-11-05", "barcode": None},
]


def mv(id, product_id, type, quantity, stock_after, source="app", minute=0, **kw):
    return {"id": id, "product_id": product_id, "type": type, "quantity": quantity, "stock_after": stock_after, "source": source, "created_at": f"2026-12-01T10:{minute:02d}:00+05:30",
            "order_id": None, "expiry_date": None, "procured_on": None, "barcode": None, **kw}


MOVES = [
    mv(1, 1, "purchase", 5, 5, minute=1, expiry_date="2028-01-01", procured_on="2026-11-01"),   # one batch fits both dates
    mv(2, 1, "purchase", 1, 6, minute=2, expiry_date="2028-01-01"),                              # two batches have this expiry: not tied to either
    mv(3, 1, "sale", 2, 4, "website", minute=3, order_id="o-1", expiry_date="2028-01-01", procured_on="2026-11-20"),
    mv(4, 1, "sale", 1, 3, "writeoff", minute=4),                                                # carries nothing to match on
    mv(5, 2, "purchase", 1, 1, minute=5, procured_on="2026-11-05"),                              # matched on the procured date alone
    mv(6, 2, "return", 2, 3, "website", minute=6, order_id="o-2"),
    mv(7, 3, "purchase", 7, 7, minute=7),                                                        # the test product
]


class Tables(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = {"master_products": CATALOG, "store_inventory": STOCK, "inventory_batches": BATCHES, "inventory_movements": MOVES, "website_order_batch_takes": []}
        cls.con = duckdb.connect()
        init_raw(cls.con)
        cls.con.execute("SET TimeZone='Asia/Kolkata'")
        cls.patch = patch.object(core, "CON", cls.con)
        cls.patch.start()
        with patch.object(extract, "ReadOnlySupabase") as supabase:
            supabase.return_value.select.side_effect = lambda table, params: source[table]
            extract.extract_small(cls.con, only={"raw_catalog_master", "raw_inventory_stock", "raw_inventory_batches", "raw_inventory_movements", "raw_inventory_takes"})

    @classmethod
    def tearDownClass(cls):
        cls.patch.stop()
        cls.con.close()

    def rows(self, key):
        return it.read_table(key)

    def test_headers_are_those_of_the_production_exports(self):
        want = {
            "stock": ["product_id", "Product-id", "Product Name", "Brand", "quantity", "updated_at"],
            "batches": ["id", "product_id", "Product-id", "Product Name", "Brand", "expiry_date", "quantity", "received_at", "updated_at", "procured_on", "expiry_alert", "barcode"],
            "movements": ["id", "product_id", "Product-id", "Product Name", "Brand", "type", "quantity", "stock_after", "created_at", "source", "order_id", "expiry_date",
                          "procured_on", "barcode"],
            "purchases": ["master_data.Product-id", "master_data.Product Name", "master_data.Brand", "master_data.Category L1", "master_data.Category L2", "master_data.MRP",
                          "master_data.Selling Price", "master_data.SKU Size", "master_data.QT", "master_data.bar_code", "inventory_batches.id", "inventory_batches.quantity",
                          "inventory_movements.id", "inventory_movements.type", "inventory_movements.quantity", "inventory_movements.stock_after",
                          "inventory_movements.created_at", "inventory_movements.source", "inventory_movements.expiry_date", "inventory_movements.procured_on"],
        }
        for key, cols in want.items():
            self.assertEqual([c for c, _ in it.TABLES[key]["columns"]], cols, key)
        sales = [c for c, _ in it.TABLES["sales"]["columns"]]
        self.assertEqual(sales[-2:], ["inventory_movements.order_id", "inventory_movements.expiry_date"])
        self.assertEqual(len([c for c, _ in it.TABLES["sheet"]["columns"]]), 25)

    def test_the_test_product_is_in_no_table(self):
        for key in it.ORDER:
            self.assertNotIn(TEST_PRODUCT_ID, [r.get("Product-id") or r.get("master_data.Product-id") for r in self.rows(key)], key)
        self.assertEqual(len(self.rows("stock")), 2)
        self.assertEqual({r["id"] for r in self.rows("movements")}, {1, 2, 3, 4, 5, 6})

    def test_a_movement_is_tied_to_the_one_batch_that_fits(self):
        batch = {r["inventory_movements.id"]: r["inventory_batches.id"] for r in self.rows("purchases") + self.rows("sales")}
        self.assertEqual(batch, {1: 10, 2: None, 3: 11, 4: None, 5: 12, 6: None})

    def test_purchases_are_purchases_and_the_rest_is_sales_writeoffs_and_returns(self):
        self.assertEqual([r["inventory_movements.id"] for r in self.rows("purchases")], [1, 2, 5])
        self.assertEqual([r["inventory_movements.id"] for r in self.rows("sales")], [3, 4, 6])
        first = self.rows("purchases")[0]
        self.assertEqual((first["master_data.Product Name"], first["master_data.MRP"], first["inventory_batches.quantity"]), ("Cream", 500, 4))

    def test_unit_movements_have_one_row_per_unit_whatever_the_quantity(self):
        units = self.rows("units")
        self.assertEqual(len(units), 5 + 1 + 2 + 1 + 1 + 2)  # the quantities of the six movements; the test product's 7 are left out
        self.assertEqual(sum(1 for r in units if r["movement_id"] == 1), 5)
        self.assertTrue(all(r["unit_change"] in (1, -1) and abs(r["stock_after"] - r["stock_before"]) == 1 for r in units))
        by = {}
        for r in units:
            by.setdefault(r["movement_id"], []).append(r)
        recorded = {m["id"]: m["stock_after"] for m in MOVES}
        for mid, g in by.items():
            g.sort(key=lambda r: r["unit_no"])
            self.assertEqual(g[-1]["stock_after"], recorded[mid], mid)         # the last unit lands on the level the ledger recorded
            self.assertEqual([r["stock_before"] for r in g[1:]], [r["stock_after"] for r in g[:-1]], mid)  # the units follow each other
        self.assertEqual([(r["unit_no"], r["stock_before"], r["stock_after"]) for r in by[3]], [(1, 6, 5), (2, 5, 4)])  # a sale of 2 that left 4: 6 -> 5 -> 4

    def test_unit_movements_name_write_offs_and_returns(self):
        kinds = {r["movement_id"]: (r["kind"], r["unit_change"]) for r in self.rows("units")}
        self.assertEqual(kinds, {1: ("Purchase", 1), 2: ("Purchase", 1), 3: ("Website sale", -1), 4: ("Write-off", -1), 5: ("Purchase", 1), 6: ("Return", 1)})

    def test_the_product_sheet_has_the_extra_columns(self):
        row = {r["Product-id"]: r for r in self.rows("sheet")}["p-a"]
        self.assertEqual((row["Skin Type"], row["MRP"], row["Selling Price"], row["bar_code"]), ("Dry", 500, 450, "111"))
        self.assertEqual(len(self.rows("sheet")), 2)


class Excel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        Tables.setUpClass.__func__(cls)

    @classmethod
    def tearDownClass(cls):
        Tables.tearDownClass.__func__(cls)

    def test_one_sheet_per_table_with_the_same_rows_and_headers(self):
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(it.build_workbook(it.ORDER)))
        self.assertEqual(len(wb.worksheets), len(it.ORDER))
        for key, ws in zip(it.ORDER, wb.worksheets):
            self.assertEqual([c.value for c in ws[1]], [c for c, _ in it.TABLES[key]["columns"]], key)
            self.assertEqual(ws.max_row - 1, len(it.read_table(key)), key)
            self.assertEqual(ws.freeze_panes, "A2")

    def test_dates_and_numbers_are_real_cells(self):
        from openpyxl import load_workbook
        ws = load_workbook(io.BytesIO(it.build_workbook(["movements"]))).worksheets[0]
        head = [c.value for c in ws[1]]
        row = [c.value for c in ws[2]]
        self.assertIsInstance(row[head.index("created_at")].year, int)  # a date, not text
        self.assertIsNone(row[head.index("created_at")].tzinfo)
        self.assertEqual(row[head.index("quantity")], 5)

    def test_unknown_tables_are_refused(self):
        with self.assertRaises(HTTPException) as c:
            it.inventory_export(tables="stock,nope")
        self.assertEqual(c.exception.status_code, 400)
        self.assertEqual(it.inventory_export(tables="stock").headers["content-disposition"].split("filename=")[1].split("-2")[0], '"StoreInventory')


if __name__ == "__main__":
    unittest.main()
