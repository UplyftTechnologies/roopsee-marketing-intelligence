"""Price vs shoppers: how a cart is worked out, what counts as leaving checkout, and which prices a visit saw. Made-up data in memory."""

import json
import unittest
from unittest.mock import patch

import duckdb

from mi import core, extract, price_shoppers as S, prices, transform
from mi.db import RAW_SCHEMAS, init_raw

A, B = "RS/T/AA/ALFA/50/01", "RS/T/BB/BETA/90/01"


def ev(i, session, time, name, day="2026-12-01", device="Mobile", **extra):
    return {"id": i, "created_at": f"{day}T{time}+05:30", "event_name": name, "session_id": session, "visitor_id": f"browser-{session.split('.')[0]}",
            "device": device, "city": "Pune", "page_link": "https://roopsee.com/x", "extra_data": extra}


def add(i, session, time, pid, price, **kw):
    return ev(i, session, time, "add_to_cart", items=[{"item_id": pid, "item_name": pid, "price": price, "quantity": 1}], **kw)


EVENTS = [
    # left: viewed, added at 500, reached checkout, no order
    ev("1", "left", "10:00:00", "page_viewed_product_detail", product_id=A), add("2", "left", "10:01:00", A, 500),
    ev("3", "left", "10:02:00", "page_viewed_checkout", cart_items="1", cart_total="540", delivery_fee="40"),
    # removed A again before checkout: only B was in the cart
    add("4", "swap", "11:00:00", A, 500), add("5", "swap", "11:01:00", B, 200),
    ev("6", "swap", "11:02:00", "remove_from_cart", items=[{"item_id": A}]), ev("7", "swap", "11:03:00", "page_viewed_checkout", cart_items="1"),
    # added in one visit, checked out in a later one of the same browser
    add("8", "back.1", "09:00:00", B, 210, day="2026-11-30"), ev("9", "back.2", "12:00:00", "page_viewed_checkout", cart_items="2"),
    # ordered
    add("10", "buyer", "13:00:00", A, 480), ev("11", "buyer", "13:01:00", "page_viewed_checkout", cart_items="1"),
    # only looked
    ev("12", "looker", "14:00:00", "page_viewed_product_detail", product_id=A),
    # a checkout nobody can fill: nothing was added
    ev("13", "empty", "15:00:00", "page_viewed_checkout", cart_items="1"),
]


class PriceShoppers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.con = duckdb.connect()
        cls.addClassCleanup(cls.con.close)
        init_raw(cls.con)
        extract._insert(cls.con, "raw_event_log", extract._frame(EVENTS, RAW_SCHEMAS["raw_event_log"]), ignore=True)
        for pid, name, price in ((A, "Alfa Face Serum", 480), (B, "Beta Body Lotion", 200)):
            cls.con.execute("INSERT INTO raw_catalog_master (product_id, product_name, brand, mrp, selling_price, sku_size) VALUES (?, ?, ?, 600, ?, '50ml')",
                            [pid, name, name.split()[0], price])
        cls.con.execute("INSERT INTO raw_orders (id, session_id, items, total, status, payment_method, created_at) VALUES ('order-1', 'buyer', ?, 480, 'confirmed', 'COD', '2026-12-01T13:02:00+05:30')",
                        [json.dumps([{"id": A, "name": "Alfa Face Serum", "qty": 1, "price": 480}])])
        transform.run(cls.con)
        prices.price_init(cls.con)
        for pid, site, url, at, price in ((A, "nykaa", "u1", "2026-12-01 08:00:00", 450), (A, "tira", "u2", "2026-11-20 08:00:00", 100), (B, "nykaa", "u3", "2026-12-01 08:00:00", 220)):
            cls.con.execute("INSERT INTO price_snapshots (run_id, product_id, site, url, fetched_at, ok, price) VALUES (1, ?, ?, ?, ?, true, ?)", [pid, site, url, at, price])
        cls.con.execute("INSERT INTO price_own VALUES (1, ?, 490, 600, '2026-12-01 08:00:00', false)", [A])
        cls.con.execute("INSERT INTO price_matches (product_id, site, url, status) VALUES (?, 'nykaa', 'u1', 'matched')", [A])

    def call(self, fn, **params):
        with patch.object(core, "CON", self.con):
            return fn(date_from="2026-12-01", date_to="2026-12-01", **params)

    def test_left_checkout_and_prices(self):
        d = self.call(S.shoppers)
        left = {(r["session_id"], r["product_id"]): r for r in d["left"]}
        self.assertEqual(set(left), {("left", A), ("swap", B), ("back.2", B)})
        r = left[("left", A)]
        self.assertEqual((r["price"], r["price_source"]), (500, "add to cart"))
        self.assertEqual((r["cheapest_site"], r["cheapest_price"]), ("nykaa", 450))  # the 100 at Tira is too old to count
        self.assertAlmostEqual(r["gap"], 0.1111)
        self.assertEqual((r["price_now"], r["now_cheaper_by"], r["cart"], r["delivery_fee"]), (480, 20, "complete", 40))
        self.assertEqual(left[("back.2", B)]["cart"], "earlier visit")
        self.assertEqual(left[("back.2", B)]["price"], 210)
        self.assertEqual(d["summary"]["checkout_visits"], 5)
        self.assertEqual(d["summary"]["cart_unknown"], 1)

    def test_product_days_and_bands(self):
        d = self.call(S.shopper_product, product_id=A)
        self.assertEqual(d["totals"], {"views": 4, "carts": 3, "checkout": 2, "left": 1, "orders": 1})
        self.assertEqual(len(d["days"]), 1)
        self.assertEqual((d["days"][0]["ours"], d["days"][0]["nykaa"], d["days"][0]["shop_cheaper"]), (490, 450, True))
        stages = {r["session_id"]: r["stage"] for r in d["visits"]}
        self.assertEqual(stages, {"left": "left", "swap": "added", "buyer": "ordered", "looker": "viewed"})
        looker = next(r for r in d["visits"] if r["session_id"] == "looker")
        self.assertEqual((looker["price"], looker["price_source"]), (490, "recorded"))
        bands = {r["band"]: r for r in self.call(S.shoppers)["bands"]}
        self.assertEqual(sum(r["views"] for r in bands.values()), 5)  # the cart carried over from the day before is not a view

    def test_session_events_get_their_products(self):
        raw = {"1": {"x": json.dumps({"product_id": A})}, "2": {"x": json.dumps({"items": [{"item_id": B, "price": 210}]})}, "3": {"x": "{}"}}
        events = [{"id": "1", "event_key": "wishlist", "event_name": "added_to_wishlist", "path": None, "product_name": None},
                  {"id": "2", "event_key": "add_to_cart", "event_name": "add_to_cart", "path": None, "product_name": None},
                  {"id": "3", "event_key": "product_view", "event_name": "page_viewed_product_detail", "path": "/x", "product_name": "Product"},
                  {"id": "4", "event_key": "order_placed", "event_name": "order_placed", "order_id": "ORDER-1"},
                  {"id": "5", "event_key": "order_placed", "event_name": "order_placed", "order_id": "someone-else"}]
        with patch.object(core, "CON", self.con):
            S.tag_events("buyer", events, raw)
        got = [[(p["product_id"], p["price"], p["price_source"]) for p in e.get("products", [])] for e in events]
        self.assertEqual(got, [[(A, None, None)], [(B, 210, "add to cart")], [], [(A, 480, "order")], []])

    def test_prices_at_an_event_and_lowest_ever(self):
        with patch.object(core, "CON", self.con):
            d = S.price_of_product(A, at="2026-12-01T10:01:00", price=500, price_source="add to cart")
        self.assertEqual((d["then"]["price"], d["then"]["shops"]["nykaa"], d["then"]["shops"]["tira"], d["then"]["cheapest_site"]), (500, 450, None, "nykaa"))
        self.assertEqual((d["row"]["lowest"]["price"], d["row"]["lowest"]["on"]), (450, ["nykaa"]))  # the 100 at Tira is from a page that is not matched

    def test_session_list_products(self):
        with patch.object(core, "CON", self.con):
            got = S.session_products(["swap", "buyer", "looker", "empty"])
        self.assertEqual([(p["product_id"], p["did"], p["price"]) for p in got["swap"]], [(A, "Added to cart", 500), (B, "Added to cart", 200)])
        self.assertEqual([(p["product_id"], p["did"]) for p in got["looker"]], [(A, "Viewed")])
        self.assertEqual(got["buyer"][0]["did"], "Added to cart")  # this order has no order_placed event: the add is the furthest event
        self.assertNotIn("empty", got)

    def test_event_rows_get_their_products(self):
        rows = [{"id": "2", "session_id": "left", "event_key": "add_to_cart", "event_name": "add_to_cart", "path": None, "product_name": None},
                {"id": "x", "session_id": "buyer", "event_key": "order_placed", "event_name": "order_placed", "order_id": "order-1"},
                {"id": "3", "session_id": "empty", "event_key": "checkout_view", "event_name": "page_viewed_checkout"}]
        with patch.object(core, "CON", self.con):
            S.tag_event_rows(rows, {"2": {"x": json.dumps({"items": [{"item_id": A, "price": 500}]})}})
        self.assertEqual([[p["product_id"] for p in r.get("products", [])] for r in rows], [[A], [A], []])

    def test_band_edges(self):
        self.assertEqual([S.band_of(g) for g in (-0.02, -0.01, 0.01, 0.05, 0.15, 0.16, None)], ["cheaper", "same", "same", "up5", "up15", "over15", None])


if __name__ == "__main__":
    unittest.main()
