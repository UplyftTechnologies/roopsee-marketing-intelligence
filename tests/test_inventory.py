"""Offline checks for the Inventory report: stock, batches, expiry and the stock ledger."""
import unittest
from datetime import date, timedelta
from unittest.mock import patch

import duckdb

from mi import core, extract
from mi.db import init_raw
from mi.inventory import inventory_report
from mi.products import TEST_PRODUCT_ID

TODAY = date.today()
IN = lambda days: (TODAY + timedelta(days=days)).isoformat()  # noqa: E731
NOW = "2026-01-01T10:00:00+05:30"

CATALOG = [  # master sheet rows as the pull returns them: `master_id` (the sheet's id) is what the inventory tables point at
    {"master_id": 1, "product_id": "p-out", "product_name": "Cream", "brand": "Roopsee", "category_l1": "Face", "selling_price": 500},
    {"master_id": 2, "product_id": "p-soon", "product_name": "Serum", "brand": "Roopsee", "category_l1": "Face", "selling_price": 800},
    {"master_id": 3, "product_id": "p-fast", "product_name": "Gel", "brand": "Other", "category_l1": "Body", "selling_price": 100},
    {"master_id": 4, "product_id": "p-idle", "product_name": "Mask", "brand": "Other", "category_l1": "Face", "selling_price": 250},
    {"master_id": 5, "product_id": TEST_PRODUCT_ID, "product_name": "Checkout test", "selling_price": 1},
]
STOCK = [
    {"product_id": 1, "quantity": 0, "updated_at": NOW},
    {"product_id": 2, "quantity": 6, "updated_at": NOW},
    {"product_id": 3, "quantity": 5, "updated_at": NOW},
    {"product_id": 4, "quantity": 10, "updated_at": NOW},
    {"product_id": 5, "quantity": 3, "updated_at": NOW},
]
BATCHES = [
    {"id": 10, "product_id": 1, "expiry_date": IN(400), "quantity": 0},                                  # sold out
    {"id": 11, "product_id": 2, "expiry_date": IN(30), "quantity": 2, "expiry_alert": "near"},           # inside 90 days
    {"id": 12, "product_id": 2, "expiry_date": IN(-5), "quantity": 1},                                   # already expired
    {"id": 13, "product_id": 2, "expiry_date": IN(500), "quantity": 3},
    {"id": 14, "product_id": 3, "expiry_date": IN(700), "quantity": 5},
    {"id": 15, "product_id": 4, "expiry_date": None, "quantity": 10},                                    # no expiry date
    {"id": 16, "product_id": 5, "expiry_date": IN(700), "quantity": 3},
]


def moves():
    now = f"{TODAY.isoformat()}T09:00:00+05:30"
    old = f"{(TODAY - timedelta(days=60)).isoformat()}T09:00:00+05:30"
    rows = [
        {"id": 1, "product_id": 3, "type": "purchase", "quantity": 50, "stock_after": 50, "created_at": old, "source": "app"},
        {"id": 2, "product_id": 3, "type": "sale", "quantity": 40, "stock_after": 9, "created_at": now, "source": "website", "order_id": "o-1"},
        {"id": 3, "product_id": 3, "type": "sale", "quantity": 4, "stock_after": 5, "created_at": now, "source": "writeoff"},  # not a sale
        {"id": 4, "product_id": 4, "type": "sale", "quantity": 1, "stock_after": 10, "created_at": old, "source": "app"},       # too old for the 30 days
        {"id": 5, "product_id": 5, "type": "sale", "quantity": 1, "stock_after": 3, "created_at": now, "source": "app"},
    ]
    return [{"expiry_date": None, "procured_on": None, "barcode": None, "order_id": None, **r} for r in rows]


def report(stock=STOCK, batches=BATCHES, movements=None, catalog=CATALOG):
    source = {"master_products": catalog, "store_inventory": stock, "inventory_batches": batches, "inventory_movements": movements if movements is not None else moves()}
    with duckdb.connect() as con:
        init_raw(con)
        con.execute("SET TimeZone='Asia/Kolkata'")
        with patch.object(core, "CON", con), patch.object(extract, "ReadOnlySupabase") as supabase:
            supabase.return_value.select.side_effect = lambda table, params: source[table]
            extract.extract_small(con, only={"raw_catalog_master", "raw_inventory_stock", "raw_inventory_batches", "raw_inventory_movements"})
            return inventory_report()


class InventoryReport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = report()
        cls.rows = {r["product_id"]: r for r in cls.data["rows"]}

    def test_joins_to_the_catalog_and_hides_the_test_sku(self):
        self.assertEqual(set(self.rows), {"p-out", "p-soon", "p-fast", "p-idle"})
        self.assertEqual((self.rows["p-soon"]["name"], self.rows["p-soon"]["brand"], self.rows["p-soon"]["category"]), ("Serum", "Roopsee", "Face"))
        self.assertEqual(self.data["catalog_linked"], 4)
        self.assertTrue(all(r["product_id"] != TEST_PRODUCT_ID for r in self.data["batches"] + self.data["movements"]))

    def test_status_ranks_out_then_expiring_then_low_then_idle(self):
        self.assertEqual({k: r["status"] for k, r in self.rows.items()}, {"p-out": "out", "p-soon": "expiring", "p-fast": "low", "p-idle": "idle"})

    def test_expiry_counts_only_units_still_on_the_shelf(self):
        soon = self.rows["p-soon"]
        self.assertEqual((soon["expiring_units"], soon["expired_units"], soon["batches"], soon["batch_units"]), (2, 1, 3, 6))
        self.assertEqual(soon["days_to_expiry"], -5)       # the earliest batch with units, which is the expired one
        self.assertEqual(soon["near_batches"], 1)
        self.assertEqual(self.rows["p-out"]["batches"], 0)  # a sold-out batch is not a batch in stock
        idle = self.rows["p-idle"]
        self.assertEqual((idle["next_expiry"], idle["undated_units"], idle["expiring_units"]), (None, 10, 0))

    def test_writeoffs_are_not_sales_and_old_sales_are_outside_the_window(self):
        fast = self.rows["p-fast"]
        self.assertEqual((fast["sold"], fast["written_off"]), (40, 4))
        self.assertEqual(fast["days_cover"], round(5 / (40 / 30), 1))
        idle = self.rows["p-idle"]
        self.assertEqual((idle["sold"], idle["sold_all"], idle["days_cover"]), (0, 1, None))

    def test_totals_and_stock_value(self):
        k = self.data["kpis"]
        self.assertEqual((k["products"], k["units"], k["out"], k["low"], k["expiring"], k["idle"], k["near"]), (4, 21, 1, 1, 1, 2, 1))  # not selling: the 6 units of Serum and the Mask, whatever else is said of them
        self.assertEqual(k["value"], 6 * 800 + 5 * 100 + 10 * 250)
        self.assertEqual((k["expiring_units"], k["expired_units"], k["mismatch"]), (2, 1, 0))

    def test_ledger_labels_and_order(self):
        kinds = {m["id"]: m["kind"] for m in self.data["movements"]}
        self.assertEqual(kinds, {1: "Purchase", 2: "Website sale", 3: "Write-off", 4: "App sale"})  # the test SKU's row (5) is left out
        self.assertEqual([m["id"] for m in self.data["movements"]][-1], 1)  # oldest last
        self.assertEqual(self.data["movements_total"], 5)

    def test_stock_that_disagrees_with_its_batches_is_flagged(self):
        data = report(stock=[{"product_id": 3, "quantity": 9, "updated_at": NOW}], batches=[BATCHES[4]], movements=[])
        self.assertEqual((data["kpis"]["mismatch"], data["rows"][0]["mismatch"]), (1, True))

    def test_no_inventory_gives_an_empty_report(self):
        data = report(stock=[], batches=[], movements=[])
        self.assertEqual((data["rows"], data["batches"], data["movements"], data["kpis"]["units"]), ([], [], [], 0))


if __name__ == "__main__":
    unittest.main()
