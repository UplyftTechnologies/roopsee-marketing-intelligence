"""Offline checks for the Products catalogue and its stacked offer estimates."""
import unittest
from unittest.mock import patch

import duckdb

from mi import core, extract
from mi.db import init_raw
from mi.products import TEST_PRODUCT_ID, checkout_price, offer_prices, products_catalogue


class OfferPrices(unittest.TestCase):
    def test_stacked_prices_round_each_discount_half_up(self):
        prices = offer_prices(625, 500)
        self.assertEqual(prices["off_mrp"], 0.2)
        self.assertIs(prices["new15_eligible"], True)
        self.assertEqual(prices["new15_price"], 425)       # 500 - 75
        self.assertEqual(prices["pay_online_price"], 404)  # 425 - 21 (5% = 21.25)
        self.assertEqual(prices["app_price"], 364)         # 404 - 40 (10% = 40.4)
        self.assertEqual(prices["coupon_discounts"], {"NEW15": 75, "GLO10": 50, "APP10": 40})

    def test_new15_and_app_minimums_are_inclusive(self):
        below = offer_prices(400, 298.99)
        self.assertIs(below["new15_eligible"], False)
        self.assertIsNone(below["new15_price"])
        self.assertEqual(below["pay_online_price"], 283.99)  # 298.99 - 15 (5% = 14.95, rounded to a rupee)
        self.assertEqual(below["app_price"], 283.99)         # the app discount needs a cart of ₹299
        self.assertEqual(below["coupon_discounts"], {})

        at = offer_prices(400, 299)
        self.assertIs(at["new15_eligible"], True)
        self.assertEqual(at["new15_price"], 254)
        self.assertEqual(at["pay_online_price"], 241)
        self.assertEqual(at["app_price"], 217)
        self.assertEqual(at["coupon_discounts"], {"NEW15": 45, "APP10": 24})

    def test_returning_coupon_boundaries(self):
        returning = {"GLO10", "FLAT150", "FLAT300", "FLAT500"}
        for price, expected in [
            (299, {}),
            (299.01, {"GLO10": 30}),
            (997.99, {"GLO10": 100}),
            (998, {}),
            (999, {"FLAT150": 150}),
            (1498.99, {"FLAT150": 150}),
            (1499, {"FLAT300": 300}),
            (1998.99, {"FLAT300": 300}),
            (1999, {"FLAT500": 500}),
        ]:
            with self.subTest(price=price):
                discounts = offer_prices(2500, price)["coupon_discounts"]
                self.assertEqual({code: discounts[code] for code in returning & discounts.keys()}, expected)

    def test_checkout_price_follows_the_simulator_order(self):
        # 332: NEW15 50, fees 40 (282 is under 299), online 5% of 322 = 16, app 10% of 306 = 31
        self.assertEqual(checkout_price(33200, {"new15", "fees", "online", "app"}),
                         {"coupon": "NEW15", "coupon_discount": 5000, "fees": 4000, "online": 1600, "app": 3100, "final": 27500})
        self.assertEqual(checkout_price(33200, set())["final"], 33200)
        # one cart coupon: the best of those chosen; GLO10 never carries fees
        self.assertEqual(checkout_price(99900, {"glo10", "flat150"})["coupon"], "FLAT150")
        self.assertEqual(checkout_price(30000, {"glo10", "fees"})["fees"], 0)

    def test_missing_price_does_not_count_as_ineligible(self):
        prices = offer_prices(500, None)
        self.assertEqual(prices, {
            "mrp": 500, "selling_price": None, "off_mrp": None,
            "new15_eligible": None, "new15_price": None, "pay_online_price": None, "app_price": None,
            "coupon_discounts": {},
        })
        self.assertIsNone(offer_prices(None, 500)["off_mrp"])


class ProductsCatalogue(unittest.TestCase):
    def test_reads_refreshed_catalogue_and_hides_only_the_known_test_sku(self):
        source = [
            {"product_id": TEST_PRODUCT_ID, "product_name": "Checkout test", "mrp": 1, "selling_price": 1},
            {"product_id": "trial", "product_name": "Sample", "mrp": 1, "selling_price": 1},
            {"product_id": "cream-50", "product_name": "Cream", "brand": "Roopsee", "category_l1": "Skincare",
             "category_l2": "Moisturizer", "sku_size": "50 ml", "mrp": 625, "selling_price": 500,
             "images": "https://example.com/cream.jpg|https://example.com/detail.jpg"},
            {"product_id": "cream-100", "product_name": "Cream", "sku_size": "100 ml", "mrp": 999, "selling_price": 850},
        ]
        with duckdb.connect() as con:
            init_raw(con)
            with patch.object(core, "CON", con), patch.object(extract, "ReadOnlySupabase") as supabase:
                self.assertEqual(products_catalogue()["rows"], [])
                supabase.return_value.select.return_value = source
                extract.extract_small(con, only={"raw_catalog_master"})
                data = products_catalogue()

        rows = {row["product_id"]: row for row in data["rows"]}
        self.assertEqual(set(rows), {"trial", "cream-50", "cream-100"})
        self.assertEqual((rows["cream-50"]["size"], rows["cream-100"]["size"]), ("50 ml", "100 ml"))
        self.assertEqual(rows["cream-50"]["image"], "https://example.com/cream.jpg")
        self.assertEqual(rows["cream-50"]["app_price"], 364)
        self.assertEqual(rows["cream-50"]["coupon_discounts"]["NEW15"], 75)
        self.assertEqual({coupon["code"] for coupon in data["rules"]["coupons"]}, {"NEW15", "GLO10", "FLAT150", "FLAT300", "FLAT500", "APP10"})
