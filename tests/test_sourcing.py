"""Offline checks for the sourcing sheet import (made-up rows, an in-memory database).

Run:  .venv/Scripts/python -m unittest tests.test_sourcing -v
"""
import base64
import io
import unittest
from unittest.mock import patch

import duckdb
from fastapi import HTTPException

from mi import core, inventory_tables as it, sourcing as s
from mi.db import init_raw

HEAD = "Product UID;Unit No.;Product name ;Procurement Date;Brand;Category L2;Category L1;MRP;Sku size ;;Source MRP;Sourcing price pp;Selling Price  "


def sheet(*rows, head=HEAD, sep=";", encoding="utf-8"):
    lines = [head] + [sep.join(r) for r in rows]
    return base64.b64encode("\n".join(lines).encode(encoding)).decode()


def line(uid, mrp, pp, name="Prod", date="", brand="B"):
    return [uid, "", name, date, brand, "", "", "100", "", "", mrp, pp, pp]


CATALOG = [(1, "RS/A/01", "Cream"), (2, "RS/A/02", "Cream big"), (3, "RS/B/01", "Serum"), (4, "RS/C/05", "Mask"), (5, "RS/D/01", "Toner"), (6, "RS/T/TE/ROOP/1/01", "Test")]


class Sourcing(unittest.TestCase):
    def setUp(self):
        self.con = duckdb.connect()
        init_raw(self.con)
        self.con.execute("SET TimeZone='Asia/Kolkata'")
        for mid, pid, name in CATALOG:
            self.con.execute("INSERT INTO raw_catalog_master (master_id, product_id, product_name) VALUES (?, ?, ?)", [mid, pid, name])
        self.patch = patch.object(core, "CON", self.con)
        self.patch.start()
        s.ensure()

    def tearDown(self):
        self.patch.stop()
        self.con.close()

    def preview(self, data, mapping=None):
        return s.sourcing_preview(s.SheetIn(file="s.csv", data=data, mapping=mapping or {}))

    def apply(self, data, mapping=None, picks=None):
        return s.sourcing_apply(s.ApplyIn(file="s.csv", data=data, mapping=mapping or {}, picks=picks or {}))

    def stored(self):
        return {r["product_id"]: (r["source_mrp"], r["sourcing_price_pp"]) for r in core.q("SELECT * FROM product_sourcing")}

    def test_reads_a_semicolon_file_with_padded_headers_and_exact_codes(self):
        pv = self.preview(sheet(line("RS/A/01", "2499", "2499.00"), line("RS/B/01", "1,800", "1540.50")))
        self.assertEqual([(x["product_id"], x["new"]["source_mrp"], x["new"]["sourcing_pp"], x["change"]) for x in pv["ready"]],
                         [("RS/A/01", 2499.0, 2499.0, "new"), ("RS/B/01", 1800.0, 1540.5, "new")])
        self.assertEqual((pv["counts"]["choose"], pv["counts"]["attention"]), (0, 0))

    def test_the_extra_last_number_is_trimmed_when_the_shorter_code_exists(self):
        pv = self.preview(sheet(line("RS/A/01/03", "50", "40")))
        self.assertEqual([(x["product_id"], x["trimmed"]) for x in pv["ready"]], [("RS/A/01", ["RS/A/01/03"])])
        self.assertEqual(pv["attention"], [])

    def test_repeated_rows_with_the_same_values_need_no_choice_and_different_ones_do(self):
        pv = self.preview(sheet(line("RS/A/01/01", "50", "40"), line("RS/A/01/02", "50", "40"), line("RS/B/01", "10", "9"), line("RS/B/01", "10", "8", date="01/01/26")))
        self.assertEqual([(x["product_id"], x["rows"]) for x in pv["ready"]], [("RS/A/01", 2)])
        self.assertEqual([x["product_id"] for x in pv["choose"]], ["RS/B/01"])
        self.assertEqual([(o["source_mrp"], o["sourcing_pp"]) for o in pv["choose"][0]["options"]], [(10.0, 8.0), (10.0, 9.0)])

    def test_a_product_with_different_values_is_not_filled_until_the_user_picks(self):
        data = sheet(line("RS/B/01", "10", "9"), line("RS/B/01", "10", "8"))
        out = self.apply(data)
        self.assertEqual((out["saved"], out["not_picked"]), (0, 1))
        self.assertEqual(self.stored(), {})
        opts = self.preview(data)["choose"][0]["options"]
        pick = next(o["i"] for o in opts if o["sourcing_pp"] == 9.0)
        self.assertEqual(self.apply(data, picks={"RS/B/01": pick})["saved"], 1)
        self.assertEqual(self.stored(), {"RS/B/01": (10.0, 9.0)})

    def test_codes_that_do_not_match_are_shown_with_a_suggestion_and_never_matched_by_themselves(self):
        pv = self.preview(sheet(line("RS/A/03", "5", "4"), line("RS/Z/01", "5", "4")))
        self.assertEqual(pv["ready"], [])
        by = {a["uid"]: a for a in pv["attention"]}
        self.assertEqual(by["RS/A/03"]["suggestion"]["product_id"], "RS/A/02")  # the nearest number of the same family
        self.assertIsNone(by["RS/Z/01"]["suggestion"])
        self.assertEqual(self.apply(sheet(line("RS/A/03", "5", "4")))["saved"], 0)

    def test_a_mapped_code_is_used_and_remembered_and_a_skip_is_remembered(self):
        data = sheet(line("RS/A/03", "5", "4"), line("RS/Z/01", "7", "6"))
        mapping = {"RS/A/03": "RS/A/02", "RS/Z/01": None}
        pv = self.preview(data, mapping)
        self.assertEqual([x["product_id"] for x in pv["ready"]], ["RS/A/02"])
        self.assertEqual({a["uid"]: a["choice"] for a in pv["attention"]}, {"RS/A/03": "RS/A/02", "RS/Z/01": "skip"})
        self.apply(data, mapping)
        again = self.preview(data)  # a later sheet: no mapping sent, the earlier choices still count
        self.assertEqual([(x["product_id"], x["change"]) for x in again["ready"]], [("RS/A/02", "same")])
        self.assertTrue(all(a["remembered"] for a in again["attention"]))

    def test_a_mapping_to_an_unknown_product_is_ignored(self):
        pv = self.preview(sheet(line("RS/Z/01", "7", "6")), {"RS/Z/01": "RS/NOPE/01"})
        self.assertEqual((pv["ready"], pv["attention"][0]["choice"]), ([], None))
        self.apply(sheet(line("RS/Z/01", "7", "6")), {"RS/Z/01": "RS/NOPE/01"})
        self.assertEqual(core.q("SELECT count(*) AS n FROM sourcing_aliases")[0]["n"], 0)

    def test_new_values_replace_old_ones_a_blank_keeps_the_old_one_and_the_same_is_not_a_change(self):
        self.apply(sheet(line("RS/A/01", "100", "90")))
        pv = self.preview(sheet(line("RS/A/01", "120", "")))
        self.assertEqual((pv["ready"][0]["change"], pv["ready"][0]["new"]), ("changed", {"source_mrp": 120.0, "sourcing_pp": 90.0, "brand_sourcing": None}))
        self.assertEqual(self.preview(sheet(line("RS/A/01", "100", "90")))["ready"][0]["change"], "same")

    def test_undo_puts_back_what_the_last_import_changed(self):
        self.apply(sheet(line("RS/A/01", "100", "90")))
        self.apply(sheet(line("RS/A/01", "120", "95"), line("RS/B/01", "10", "9")))
        self.assertEqual(self.stored(), {"RS/A/01": (120.0, 95.0), "RS/B/01": (10.0, 9.0)})
        self.assertEqual(s.sourcing_undo()["products"], 1)
        self.assertEqual(self.stored(), {"RS/A/01": (100.0, 90.0)})
        s.sourcing_undo()
        self.assertEqual(self.stored(), {})
        with self.assertRaises(HTTPException):
            s.sourcing_undo()

    def test_brand_sourcing_is_read_like_the_other_two_columns(self):
        head = HEAD + ";Brand Sourcing"
        data = sheet(line("RS/A/01", "100", "90") + ["Acme Traders"], line("RS/B/01", "10", "9") + [""], head=head)
        self.apply(data)
        got = {r["product_id"]: r["brand_sourcing"] for r in core.q("SELECT product_id, brand_sourcing FROM product_sourcing")}
        self.assertEqual(got, {"RS/A/01": "Acme Traders", "RS/B/01": None})
        self.assertEqual(self.preview(data)["columns"]["brand_sourcing"], "Brand Sourcing")

    def test_a_sheet_with_only_brand_sourcing_fills_it_and_keeps_the_saved_prices(self):
        self.apply(sheet(line("RS/A/01", "100", "90")))
        only = sheet(["RS/A/01", "Acme Traders"], ["RS/B/01", "Beta Co"], head="Product UID;Brand Sourcing")
        pv = self.preview(only)
        self.assertEqual({x["product_id"]: (x["new"], x["change"]) for x in pv["ready"]}, {
            "RS/A/01": ({"source_mrp": 100.0, "sourcing_pp": 90.0, "brand_sourcing": "Acme Traders"}, "changed"),
            "RS/B/01": ({"source_mrp": None, "sourcing_pp": None, "brand_sourcing": "Beta Co"}, "new")})
        self.apply(only)
        self.assertEqual(self.stored(), {"RS/A/01": (100.0, 90.0), "RS/B/01": (None, None)})
        s.sourcing_undo()  # the old Brand Sourcing (none) and the old prices come back together
        self.assertEqual(self.stored(), {"RS/A/01": (100.0, 90.0)})
        self.assertIsNone(core.q("SELECT brand_sourcing FROM product_sourcing")[0]["brand_sourcing"])

    def test_different_brand_sourcing_values_for_one_product_must_be_picked(self):
        pv = self.preview(sheet(["RS/A/01", "Acme"], ["RS/A/01", "Other"], head="Product UID;Brand Sourcing"))
        self.assertEqual([(x["product_id"], [o["brand_sourcing"] for o in x["options"]]) for x in pv["choose"]], [("RS/A/01", ["Acme", "Other"])])

    def test_a_sheet_keyed_by_brand_applies_to_every_product_of_the_brand(self):
        self.con.execute("UPDATE raw_catalog_master SET brand = CASE WHEN master_id IN (1, 2) THEN 'Dr. Althea' WHEN master_id = 3 THEN 'Beta' END")
        data = sheet(["dr althea", "Acme Traders"], ["Betta", "Beta Co"], ["Gamma", ""], ["Delta", "X"], head="Brand;Brand Sourcing")
        pv = self.preview(data)
        self.assertEqual(pv["mode"], "brand")
        self.assertEqual({x["product_id"]: x["new"]["brand_sourcing"] for x in pv["ready"]}, {"RS/A/01": "Acme Traders", "RS/A/02": "Acme Traders"})
        by = {a["uid"]: a for a in pv["attention"]}
        self.assertEqual(sorted(by), ["Betta", "Delta"])  # a blank value is nothing to apply; a misspelt brand is shown with the nearest brand
        self.assertEqual(by["Betta"]["suggestion"]["product_id"], "Beta")
        self.assertIsNone(by["Delta"]["suggestion"])
        pv = self.preview(data, {"Betta": "Beta"})
        self.assertEqual({x["product_id"] for x in pv["ready"]}, {"RS/A/01", "RS/A/02", "RS/B/01"})
        self.assertEqual(self.apply(data, {"Betta": "Beta"})["saved"], 3)
        self.assertEqual(core.q("SELECT brand_sourcing FROM product_sourcing WHERE product_id = 'RS/B/01'")[0]["brand_sourcing"], "Beta Co")

    def test_a_sheet_with_no_value_column_is_refused(self):
        with self.assertRaises(HTTPException) as c:
            self.preview(sheet(["RS/A/01", "x"], head="Product UID;Colour"))
        self.assertIn("Source MRP", c.exception.detail)

    def test_other_formats_headers_and_errors(self):
        comma = sheet(["RS/A/01", "100", "90"], head="roopsee id,SOURCE MRP,sourcing  price pp", sep=",")
        self.assertEqual(self.preview(comma)["counts"]["products"], 1)
        win = sheet(["RS/A/01", "100", "90", "Café"], head="Product UID;Source MRP;Sourcing price pp;Product name", encoding="cp1252")
        self.assertEqual(self.preview(win)["counts"]["products"], 1)
        with self.assertRaises(HTTPException) as c:
            self.preview(sheet(["RS/A/01", "1"], head="Product UID;MRP"))
        self.assertIn("Source MRP", c.exception.detail)
        from openpyxl import Workbook
        wb = Workbook()
        wb.active.append(["Product UID", "Source MRP", "Sourcing price pp"])
        wb.active.append(["RS/A/01", 100, 90.5])
        buf = io.BytesIO()
        wb.save(buf)
        pv = s.sourcing_preview(s.SheetIn(file="s.xlsx", data=base64.b64encode(buf.getvalue()).decode()))
        self.assertEqual(pv["ready"][0]["new"], {"source_mrp": 100.0, "sourcing_pp": 90.5, "brand_sourcing": None})

    def test_the_columns_appear_in_the_tables_only_when_asked_for(self):
        self.con.execute("INSERT INTO raw_inventory_stock VALUES (1, 4, now())")
        self.apply(sheet(line("RS/A/01", "100", "90")))
        plain = it.inventory_table("stock")
        self.assertEqual(plain["columns"][-1], "updated_at")
        withs = it.inventory_table("stock", sourcing=True)
        self.assertEqual(withs["columns"][-3:], ["Source MRP", "Sourcing price pp", "Brand Sourcing"])
        self.assertEqual([(r["Source MRP"], r["Sourcing price pp"], r["Brand Sourcing"]) for r in withs["rows"]], [(100.0, 90.0, None)])
        units = it.inventory_table("units", sourcing=True)
        self.assertEqual(units["columns"], it.inventory_table("units")["columns"] + ["Source MRP", "Sourcing price pp", "Brand Sourcing"])
        self.assertEqual(it.inventory_table("movements", sourcing=True)["columns"], it.inventory_table("movements")["columns"])  # the ledger and batches do not get them
        self.con.execute("INSERT INTO raw_inventory_movements (id, product_id, type, quantity, stock_after, created_at, source) VALUES (1, 1, 'purchase', 3, 4, now(), 'app')")
        rows = it.inventory_table("units", sourcing=True)["rows"]
        self.assertEqual([(r["unit_no"], r["Source MRP"], r["Sourcing price pp"]) for r in rows], [(1, 100.0, 90.0), (2, 100.0, 90.0), (3, 100.0, 90.0)])
        sheet_rows = it.inventory_table("sheet", sourcing=True)["rows"]
        self.assertEqual({r["Product-id"]: r["Source MRP"] for r in sheet_rows}["RS/A/01"], 100.0)


if __name__ == "__main__":
    unittest.main()
