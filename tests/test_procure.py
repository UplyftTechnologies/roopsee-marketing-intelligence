"""Procurement: reading the four sites, matching, and keeping your decisions. No network and no database."""
import json
import os
import tempfile
import unittest
from unittest import mock
from pathlib import Path

from mi import price_sync as S, procure as R

OURS = {"product_id": "p1", "name": "Round Lab Birch Juice Moisturizing Sunscreen (50 ml)", "brand": "Round Lab", "size": "50ml", "barcode": "8809657111111"}
PAGE = '<script type="application/ld+json">%s</script>'


def listing(name="Birch Juice Moisturizing Sunscreen 50ml", brand="Round Lab", barcode="", price=1799, url="u1", in_stock=True):
    return {"name": name, "brand": brand, "barcode": barcode, "price": price, "url": url, "in_stock": in_stock}


class Reading(unittest.TestCase):
    def test_product_page(self):
        body = PAGE % json.dumps({"@type": "Product", "name": "Toner 180ml", "sku": "8809115025012", "brand": {"name": "Klairs"},
                                  "offers": [{"price": 1287, "availability": "InStock"}]})
        self.assertEqual(R.read_page(body), {"brand": "Klairs", "name": "Toner 180ml", "barcode": "8809115025012", "price": 1287.0, "in_stock": True})

    def test_unreadable_page_is_an_error_not_a_price(self):
        with self.assertRaises(ValueError):
            R.read_page("<html></html>")

    def test_shop_feed_skips_free_items(self):
        got = R.shopify_listings("faceshop", [{"vendor": "The Face Shop", "title": "Cream", "handle": "cream", "variants": [
            {"id": 1, "title": "Default Title", "price": "0.00", "available": True, "sku": "x"},
            {"id": 2, "title": "50ml", "price": "500.00", "available": False, "sku": "y"}]}])
        self.assertEqual([(x["name"], x["price"], x["in_stock"], x["url"]) for x in got], [("Cream 50ml", 500.0, False, "https://thefaceshop.in/products/cream?variant=2")])


class Matching(unittest.TestCase):
    def test_same_barcode_is_sure(self):
        self.assertTrue(R.judge(OURS, "", "anything", "8809657111111")[1])

    def test_name_brand_and_size(self):
        self.assertTrue(R.judge(OURS, "Round Lab", "Birch Juice Moisturizing Sunscreen 50ml")[1])
        self.assertIsNone(R.judge(OURS, "Other", "Birch Juice Moisturizing Sunscreen 50ml"))
        self.assertIsNone(R.judge(OURS, "Round Lab", "Birch Juice Moisturizing Sunscreen 100ml"))

    def test_unknown_size_pack_or_other_shade_needs_a_check(self):
        self.assertFalse(R.judge(OURS, "Round Lab", "Birch Juice Moisturizing Sunscreen")[1])
        self.assertFalse(R.judge(OURS, "Round Lab", "Birch Juice Moisturizing Sunscreen 50ml Pack of 2")[1])
        self.assertTrue(R._other_number("BB Cream SPF42 No.27", "BB Cream SPF42 No.23"))
        self.assertFalse(R._other_number("Birch Sunscreen", "Birch Sunscreen SPF 50"))

    def test_maccaron_link_with_a_long_sheet_name(self):
        ours = {"product_id": "p2", "brand": "Dr. althea", "size": "50ml", "barcode": None,
                "name": "Dr.Althea 147 Barrier Cream: Rich Ceramide & hyaluronic acid infused cream for dry skin"}
        links = [(u, R.link_words(u)) for u in ("https://maccaron.in/en/products/dralthea_147-barrier-cream-50ml/1",
                                                "https://maccaron.in/en/products/dralthea_345-relief-cream-50ml/2")]
        self.assertEqual(R.candidates(ours, links, [])[0], links[0][0])
        self.assertTrue(R.judge(ours, "Dr.Althea", "147 Barrier Cream 50ml")[1])
        other = R.judge(ours, "Dr.Althea", "345 Relief Cream 50ml")
        self.assertFalse(other and other[1])

    def test_kindlife_brand_page(self):
        body = PAGE % json.dumps([{"@type": "CollectionPage", "mainEntity": {"itemListElement": [
            {"name": "Eye Serum | Anti-Aging | 10ml", "url": "https://www.kindlife.in/eye-serum/", "brand": {"name": "AXIS-Y"},
             "offers": {"price": "1050", "availability": "https://schema.org/InStock"}}]}}])
        got = R.kindlife_items(body)
        self.assertEqual([(x["price"], x["in_stock"]) for x in got], [(1050.0, True)])
        links = [(u, "") for u in ("https://www.kindlife.in/eye-serum/", "https://www.kindlife.in/axis-y/")]
        self.assertEqual(R.brand_page("axis-Y", links), links[1][0])
        self.assertIsNone(R.brand_page("Maybelline", links))

    def test_kindlife_product_links_are_the_second_try(self):
        links = [(u, R.link_words(u)) for u in ("https://www.kindlife.in/birch-juice-moisturizing-sunscreen-50ml/",
                                                "https://www.kindlife.in/sunscreen-50ml/", "https://www.kindlife.in/birch-juice-moisturizing-serum50ml/")]
        self.assertEqual(R.product_links(OURS, links, []), [links[0][0]])

    def test_another_variant_is_never_trusted(self):
        ours = {"product_id": "p3", "brand": "The Face Shop", "size": "20g", "barcode": None, "name": "The Face Shop Real Nature Face Mask - Aloe"}
        got = R.judge(ours, "The Face Shop", "Real Nature Avocado Face Mask 20g")
        self.assertIsNone(got)
        self.assertTrue(R._other_number("Vitamin A Lip mask Watermelon", "Vitamin B lip mask Watermelon"))
        toner = {"product_id": "p4", "brand": "I'm From", "size": "30ml", "barcode": None, "name": "I'm From Rice Toner- Mini"}
        self.assertFalse(R.judge(toner, "I'm From", "Black Rice Toner | Hydrating | 30ml (Mini)")[1])

    def test_near_expiry_stock_is_never_trusted(self):
        name = "[near-expiry] Birch Juice Moisturizing Sunscreen 50ml"
        self.assertFalse(R.judge(OURS, "Round Lab", name)[1])
        self.assertFalse(R.judge(OURS, "Round Lab", name, "8809657111111")[1])

    def test_rejected_and_pinned(self):
        two = [listing(url="u1"), listing(url="u2", price=1900)]
        self.assertEqual(R.best_listing(OURS, two, {"rejected": ["u1"]})["url"], "u2")
        self.assertEqual(R.best_listing(OURS, two, {"pin": "u2"})["url"], "u2")
        self.assertIsNone(R.best_listing(OURS, two, {"pin": "gone"}))


class Decisions(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        env = mock.patch.dict(os.environ, {"PRICES_SUPABASE_KEY": ""})  # never the real shared data
        env.start()
        self.addCleanup(env.stop)
        self.assertFalse(S.enabled())
        self.addCleanup(setattr, R, "FILE", R.FILE)
        R.FILE = Path(folder.name) / "procurement.json"
        self.hit = {"name": "x", "price": 10, "in_stock": True, "url": "https://maccaron.in/en/products/a/1", "sure": False}

    def decide(self, action, url=None):
        R.procurement_match(R.Decision(product_id="p1", site="maccaron", action=action, url=url))

    def test_confirm_stays_sure_after_the_next_read(self):
        R._keep("p1", "maccaron", self.hit)
        self.decide("confirm", self.hit["url"])
        R._keep("p1", "maccaron", self.hit)
        self.assertTrue(R._load()["prices"]["p1"]["maccaron"]["sure"])

    def test_rejected_link_does_not_come_back(self):
        R._keep("p1", "maccaron", self.hit)
        self.decide("reject", self.hit["url"])
        R._keep("p1", "maccaron", self.hit)
        self.assertNotIn("maccaron", R._load()["prices"]["p1"])

    def test_saving_waits_while_the_file_is_busy(self):
        real, calls = os.replace, []

        def busy(a, b):
            calls.append(1)
            if len(calls) < 3:
                raise PermissionError("in use")
            real(a, b)
        with mock.patch.object(R.os, "replace", busy), mock.patch.object(R.time, "sleep"):
            R._keep("p1", "maccaron", self.hit)
        self.assertIn("maccaron", R._load()["prices"]["p1"])

    def test_not_sold_here_hides_the_listing_until_you_look_again(self):
        R._keep("p1", "maccaron", self.hit)
        self.decide("notsold")
        R._keep("p1", "maccaron", self.hit)
        self.assertNotIn("maccaron", R._load()["prices"]["p1"])
        self.decide("clear")
        R._keep("p1", "maccaron", self.hit)
        self.assertIn("maccaron", R._load()["prices"]["p1"])

    def test_a_normal_refresh_reads_saved_links_and_skips_recent_misses(self):
        R._keep("p1", "maccaron", {**self.hit, "sure": True})
        R._keep("p2", "maccaron", None)
        opened = []
        st = {"done": 0, "failed": 0}
        with mock.patch.object(R.P, "pause"), mock.patch.object(R.P, "fetch", lambda u, **k: opened.append(u) or ""),                 mock.patch.object(R, "_links", return_value=[]) as links:
            R._pages("maccaron", [{**OURS, "product_id": "p1"}, {**OURS, "product_id": "p2"}], st, False)
            self.assertEqual((opened, links.call_count, st["done"]), ([self.hit["url"]], 0, 2))
            R._pages("maccaron", [{**OURS, "product_id": "p2"}], st, True)
            self.assertEqual(links.call_count, 1)

    def test_only_the_shops_own_links(self):
        self.assertIsNone(R.clean_link("maccaron", "https://evil.example/en/products/a/1"))
        self.assertIsNone(R.clean_link("faceshop", "https://thefaceshop.in/cart"))
        self.assertEqual(R.clean_link("faceshop", "https://www.thefaceshop.in/collections/x/products/cream?variant=2&utm=1"), "https://thefaceshop.in/products/cream?variant=2")
        self.assertEqual(R.clean_link("kindlife", "https://kindlife.in/lip-balm/?ref=1"), "https://www.kindlife.in/lip-balm/")


if __name__ == "__main__":
    unittest.main()
