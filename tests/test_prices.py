"""Price intelligence: the page readers and the matching rules, offline (no network, no real database).

Run:  .venv\\Scripts\\python -m unittest tests.test_prices -v
The fixtures are real public product pages saved in Nov 2026 (tests/fixtures/prices). When a site changes its pages and its reader starts
failing on live pages, save a fresh page here, fix the reader in mi/price_sites.py, and update the expected numbers below.
"""
import gzip
import json
import os
import re
import sys
import unittest
from pathlib import Path
from unittest import mock

os.environ["PRICES_SUPABASE_KEY"] = ""  # these tests never touch the shared price store
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import duckdb  # noqa: E402
from fastapi import HTTPException  # noqa: E402

from mi import core  # noqa: E402
from mi import price_sites as P  # noqa: E402
from mi import prices as R  # noqa: E402

FIX = ROOT / "tests" / "fixtures" / "prices"


def page(name: str) -> str:
    return gzip.open(FIX / f"{name}.html.gz", "rt", encoding="utf-8").read()


class Readers(unittest.TestCase):
    def test_nykaa_regular_price_mrp_and_offer(self):
        r = P.read("nykaa", page("nykaa_instock"))
        self.assertEqual((r["price"], r["mrp"]), (1490.0, 1490.0))  # the regular price (offerPrice), not the cohort offer
        self.assertEqual(r["offer_price"], 1043.0)                  # an offer for some customers only: kept as a note
        self.assertTrue(r["in_stock"])
        self.assertEqual(r["size"], "30ml")

    def test_tira_price_from_the_product_not_the_template(self):
        r = P.read("tira", page("tira_instock"))
        self.assertEqual((r["price"], r["mrp"]), (1799.0, 1999.0))  # the page also holds a ₹1,199 placeholder product: never that
        self.assertTrue(r["in_stock"])
        self.assertIn("Axis-Y", r["name"])
        self.assertEqual(r["size"], "50 ml")

    def test_tira_unavailable_is_out_of_stock_not_an_error(self):
        r = P.read("tira", page("tira_unavailable"))
        self.assertFalse(r["in_stock"])
        self.assertIsNone(r["price"])

    def test_purplle_price_mrp_and_barcode(self):
        r = P.read("purplle", page("purplle_instock"))
        self.assertEqual((r["price"], r["mrp"]), (467.0, 599.0))
        self.assertTrue(r["in_stock"])
        self.assertTrue(r["ean"] and r["ean"].isdigit())

    def test_purplle_sold_out_still_gives_its_price(self):
        r = P.read("purplle", page("purplle_soldout"))
        self.assertFalse(r["in_stock"])
        self.assertEqual((r["price"], r["mrp"]), (1425.0, None))  # structured data says 0 and so does the script's MRP: only the price is real
        self.assertRegex(r["ean"] or "", r"^\d{13}$")  # the barcode is there even when it is sold out, so the match can still be made

    @staticmethod
    def myntra_page(change=None) -> str:
        """The saved Myntra page, or a copy whose product data was changed by change(pdpData) (to make a sold-out page: we hold no real one)."""
        body = page("myntra_instock")
        if not change:
            return body
        d = json.JSONDecoder().raw_decode(body[re.search(r"window\.__myx\s*=\s*", body).end():])[0]
        change(d["pdpData"])
        return "<script>window.__myx = " + json.dumps(d) + "</script>"

    def test_myntra_price_mrp_stock_and_size(self):
        r = P.read("myntra", self.myntra_page())
        self.assertEqual((r["price"], r["mrp"]), (195.0, 199.0))
        self.assertTrue(r["in_stock"])
        self.assertEqual((r["size"], r["stock_qty"]), ("100ML", 2))
        self.assertIn("Clean&Clear", r["name"])
        self.assertEqual([(v["size"], v["price"], v["mrp"]) for v in r["variants"]], [("100ML", 195.0, 199.0), ("150ML", 262.0, 285.0), ("240ML", 431.0, 539.0)])

    def test_myntra_sold_out_is_out_of_stock_not_an_error(self):
        def sold_out(pd):
            for s in pd["sizes"]:
                s["available"] = False
        r = P.read("myntra", self.myntra_page(sold_out))
        self.assertFalse(r["in_stock"])
        self.assertEqual(r["price"], 195.0)  # the page still shows what it cost

    def test_myntra_placeholder_size_is_not_a_size(self):
        def placeholder(pd):
            pd["sizes"][0]["allSizesList"][0]["sizeValue"] = "Brand Size"
            pd["sizes"][0]["netQuantity"] = None
        r = P.read("myntra", self.myntra_page(placeholder))
        self.assertEqual(r["size"], "100 ml")                                # the field is no size: the one written in the name is used
        self.assertEqual([v["size"] for v in r["variants"]], ["100 ml", "150ML", "240ML"])
        self.assertIsNone(P.fit_size(r, P.sizes_in("100 ml"))[1])
        self.assertTrue(P.fit_size(r, P.sizes_in("50 ml"))[1])

    def test_myntra_cheapest_seller_with_stock_is_the_price_of_a_size(self):
        def two_sellers(pd):
            one = pd["sizes"][1]["sizeSellerData"][0]
            pd["sizes"][1]["sizeSellerData"] = [dict(one, discountedPrice=200, availableCount=0, sellerPartnerId=1), dict(one, discountedPrice=270, availableCount=5, sellerPartnerId=2),
                                                dict(one, discountedPrice=262, availableCount=3, sellerPartnerId=3)]
        v = P.read("myntra", self.myntra_page(two_sellers))["variants"][1]
        self.assertEqual((v["price"], v["stock_qty"]), (262.0, 8))  # the cheaper seller that has none left does not count

    def test_a_page_without_product_data_is_refused(self):
        for site in P.SITES:
            with self.subTest(site=site), self.assertRaises(ValueError):
                P.read(site, "<html><body>Access denied</body></html>")


class Sizes(unittest.TestCase):
    """A page that sells several sizes (Nykaa) must give the price of OUR size, and a page without our size is never compared."""
    page = {"name": "Cetaphil Gentle Skin Cleanser", "price": 197.0, "mrp": 219.0, "size": None, "in_stock": True, "variants": [
        {"size": "59ml", "price": 197.0, "mrp": 219.0, "offer_price": None, "in_stock": True, "stock_qty": 20002},
        {"size": "236ml", "price": 735.0, "mrp": 799.0, "offer_price": 639.0, "in_stock": True, "stock_qty": 28469}]}

    def test_the_variant_of_our_size_is_used(self):
        got, problem = P.fit_size(self.page, P.sizes_in("236ml"))
        self.assertIsNone(problem)
        self.assertEqual((got["price"], got["mrp"], got["offer_price"]), (735.0, 799.0, 639.0))

    def test_a_page_without_our_size_is_not_compared(self):
        got, problem = P.fit_size(self.page, P.sizes_in("125ml"))
        self.assertIn("59ml", problem)

    def test_myntra_page_gives_the_price_of_our_size(self):
        got = P.read("myntra", Readers.myntra_page())
        self.assertEqual(P.fit_size(got, P.sizes_in("150 ml"))[0]["price"], 262.0)  # another size of the product, its own Myntra page
        self.assertEqual(P.fit_size(got, P.sizes_in("100 ml"))[0]["price"], 195.0)
        self.assertIn("100ML", P.fit_size(got, P.sizes_in("50 ml"))[1])

    def test_a_single_size_page_of_another_size_is_not_compared(self):
        _, problem = P.fit_size({"name": "Serum (30 ml)", "size": "30 ml", "price": 500.0}, P.sizes_in("50ml"))
        self.assertTrue(problem)
        self.assertIsNone(P.fit_size({"name": "Serum", "size": None, "price": 500.0}, P.sizes_in("50ml"))[1])  # unknown size: not refused


class Links(unittest.TestCase):
    def test_nykaaman_links_are_read_on_nykaa(self):
        self.assertEqual(P.canonical_url("https://www.nykaaman.com/d-alba-white-truffle-first-spray-serum/p/1991?skuId=3"),
                         "https://www.nykaa.com/d-alba-white-truffle-first-spray-serum/p/1991")
        self.assertEqual(P.site_of("https://www.nykaaman.com/x/p/1"), "nykaa")

    def test_other_shops_are_not_competitor_links(self):
        for u in ("https://www.amazon.in/dp/B000000000", "https://www.meesho.com/a/p/1", "https://elittybeauty.com/products/x", "", None):
            self.assertIsNone(P.canonical_url(u))

    MYN = "https://www.myntra.com/Face-Wash-and-Cleanser/Clean&Clear/CleanClear-4X-Hydrating-Foaming-Face-Wash-for-Oily--Pimple-Prone-Skin---100-ml/10125049/buy"

    def test_myntra_links(self):
        self.assertEqual(P.canonical_url(self.MYN.replace("&", "&amp;") + "?utm_source=x#top"), self.MYN)  # the sitemaps write & as &amp;
        self.assertEqual(P.canonical_url("http://myntra.com/10125049"), "https://myntra.com/10125049")
        self.assertEqual(P.site_of(self.MYN), "myntra")
        for page in ("https://www.myntra.com/personal-care", "https://www.myntra.com/face-wash?f=Brand%3AClean%20%26%20Clear", "https://www.myntra.com/a/1"):
            self.assertIsNone(P.canonical_url(page))  # category, filter and brand pages are not products

    def test_myntra_link_words_hold_the_brand_and_the_name(self):
        words = P.slug_text(self.MYN)
        self.assertIn("clean and clear", words)
        self.assertTrue(P.brand_in("Clean & Clear", words))
        self.assertEqual(P.size_verdict(P.sizes_in("100ml"), P.sizes_in(words)), "same")
        self.assertIn("wild stone", P.slug_text("https://www.myntra.com/Face-Wash/Wild+stone/Wild-stone-Men-Edge-Face-Wash-200-ml/10256713/buy"))  # + is a space

    def test_myntra_pages_are_allowed_by_its_robots(self):
        r = P.robots_rules("User-agent: *\nAllow: /\nDisallow: */name/\nDisallow: */filters*\nDisallow: */brand/*\nDisallow: *mymyntra*\n")
        self.assertTrue(P.robots_allows(r, self.MYN))
        self.assertTrue(P.robots_allows(r, "https://www.myntra.com/sitemap-bolt-cms-0.xml.gz"))
        self.assertFalse(P.robots_allows(r, "https://www.myntra.com/face-wash/filters?x=1"))

    def test_purplle_review_links_become_product_links(self):
        self.assertEqual(P.canonical_url("https://www.purplle.com/product/abc-50-ml/reviews"), "https://www.purplle.com/product/abc-50-ml")


class MyntraSitemaps(unittest.TestCase):
    """Myntra lists ~270 sitemap files of 30,000 links: read them one by one, keep only product pages (of the wanted brands), survive a bad file."""
    INDEX = "<urlset>" + "".join(f"<loc>https://www.myntra.com/sitemap-bolt-cms-{i}.xml.gz</loc>" for i in range(4)) + "<loc>https://www.myntra.com/sitemap-seo-orca-0.xml.gz</loc></urlset>"
    A = "https://www.myntra.com/Serum/Brand+X/Brand-X-Glow-Serum-30-ml/111111/buy"
    B = "https://www.myntra.com/Shirts/Other/Other-Blue-Shirt/222222/buy"

    def setUp(self):
        self.old = (P.fetch, P.pause)
        P.pause = lambda: None
        self.fail_on = {}
        self.asked = []
        P.fetch = self.fetch

    def tearDown(self):
        P.fetch, P.pause = self.old

    def fetch(self, url, timeout=40):
        self.asked.append(url)
        if url in self.fail_on:
            raise self.fail_on[url]
        if url.endswith("sitemap-index.xml.gz"):
            return self.INDEX
        return f"<urlset><loc>{self.A.replace('&', '&amp;')}</loc><loc>{self.B}</loc><loc>https://www.myntra.com/personal-care</loc></urlset>"

    def test_only_product_pages_of_the_product_files(self):
        urls = P.sitemap_urls("myntra")
        self.assertEqual(urls, sorted([self.A, self.B]))
        self.assertFalse([u for u in self.asked if "orca" in u])  # category pages are not read

    def test_only_the_wanted_brands_are_kept(self):
        self.assertEqual(P.sitemap_urls("myntra", keep=lambda u: "brandx" in P._alnum(P.slug_text(u))), [self.A])

    def test_one_bad_file_is_skipped_but_a_refusal_stops(self):
        self.fail_on = {"https://www.myntra.com/sitemap-bolt-cms-1.xml.gz": RuntimeError("HTTP 503")}
        self.assertEqual(P.sitemap_urls("myntra"), sorted([self.A, self.B]))
        self.fail_on = {"https://www.myntra.com/sitemap-bolt-cms-2.xml.gz": P.Blocked("HTTP 403")}
        with self.assertRaises(P.Blocked):
            P.sitemap_urls("myntra")

    def test_gz_files_are_unpacked(self):
        class Page:
            status, body = 200, gzip.compress(b"<loc>x</loc>")
        with mock.patch("scrapling.fetchers.Fetcher.get", return_value=Page):
            self.assertEqual(P._get("https://www.myntra.com/s.xml.gz", 5), "<loc>x</loc>")


class Matching(unittest.TestCase):
    def test_sizes(self):
        self.assertEqual(P.sizes_in("Serum [30ml]"), {(30.0, "ml")})
        self.assertEqual(P.sizes_in("1 l"), {(1000.0, "ml")})
        self.assertEqual(P.sizes_in("Sunstick 18 gm"), {(18.0, "g")})
        self.assertEqual(P.size_verdict(P.sizes_in("50 ml"), P.sizes_in("50ml")), "same")
        self.assertEqual(P.size_verdict(P.sizes_in("30 ml"), P.sizes_in("150 ml")), "different")
        self.assertEqual(P.size_verdict(P.sizes_in("30 ml"), set()), "unknown")

    def test_same_product_scores_high(self):
        st = P.slug_text("https://www.tirabeauty.com/product/axis-y-panthenol-10-skin-smoothing-shield-cream-50-ml-7612648")
        self.assertGreaterEqual(P.score("Axis-Y Panthenol 10 Skin Smoothing Shield Cream (50 ml)", "Axis-Y", st), 0.95)
        self.assertTrue(P.brand_in("Axis-Y", st))

    def test_a_different_strength_is_not_an_automatic_match(self):
        st = P.slug_text("https://www.tirabeauty.com/product/minimalist-10-glycolic-acid-toner-150ml-111")
        self.assertLess(P.score("Minimalist 8% Glycolic Acid Toner", "Minimalist", st), 0.85)

    def test_percent_written_out_is_the_same_word(self):
        st = P.slug_text("https://www.purplle.com/product/minimalist-8-percentage-glycolic-acid-face-toner-150-ml")
        self.assertGreaterEqual(P.score("Minimalist 8% Glycolic Acid Toner", "Minimalist", st), 0.85)

    def test_their_whole_title_in_our_longer_name_is_the_same_product(self):
        self.assertTrue(P.same_product("Anua Azelaic Acid 10 Hyaluron Redness Soothing Serum For Sensitive Skin", "Anua", "Anua Azelaic Acid 10 Hyaluron Redness Soothing Serum (30 ml)", "same"))
        self.assertTrue(P.same_product("1% Salicylic Acid Oil-Free Moisturizer For Face, Oily & Acne Prone Skin", "The Derma Co", "The Derma Co 1% Salicylic Acid Oil-Free Moisturizer (50g)", "same"))

    def test_no_automatic_match_without_the_same_known_size_or_with_another_strength(self):
        self.assertFalse(P.same_product("Colorbar I-Glide Eye Liner Pencil - 003 Jaded", "Colorbar", "Colorbar I-Glide Eye Pencil", "unknown"))
        self.assertFalse(P.same_product("Minimalist 8% Glycolic Acid Toner", "Minimalist", "Minimalist 10% Glycolic Acid Toner", "same"))
        self.assertFalse(P.same_product("Be Bodywise Advanced Underarm Pigmentation Kit", "Be Bodywise", "Be Bodywise 4% AHA BHA Flora Underarm Roll On & Pigmentation Repair Cream Combo", "same"))

    def test_brand_must_be_in_the_link(self):
        self.assertFalse(P.brand_in("Anua", P.slug_text("https://www.purplle.com/product/cosrx-heartleaf-cream-50-ml")))

    def test_the_tira_id_is_not_a_word(self):
        self.assertNotIn("7612648", P.slug_text("https://www.tirabeauty.com/product/axis-y-cream-50-ml-7612648"))


class PriceKey(unittest.TestCase):
    def test_the_key_is_for_the_price_role_only_and_env_keeps_its_other_lines(self):
        sys.path.insert(0, str(ROOT / "tools"))
        import make_price_key as K
        token = K.make_token("a-secret-for-the-test-only-123456", 1_700_000_000)
        self.assertEqual(K.role_of(token), "mi_price_writer")
        out = K.set_lines("# note\nPRODUCT_SUPABASE_URL=https://x\nPRICES_SUPABASE_KEY=old\n", {"PRICES_SUPABASE_KEY": token})
        self.assertEqual(out, f"# note\nPRODUCT_SUPABASE_URL=https://x\nPRICES_SUPABASE_KEY={token}\n")

    def test_without_a_key_nothing_is_marked_to_be_sent(self):
        from mi import price_sync
        self.assertFalse(price_sync.enabled())


class BrandsSizesAndRobots(unittest.TestCase):
    def test_brands_with_signs_are_found_in_links(self):
        for brand, link in (("Rom&nd", "https://www.tirabeauty.com/product/rom-nd-glasting-balm-3-5-g-123456"), ("Dr. Sheth's", "https://www.tirabeauty.com/product/dr-sheth-s-ceramide-cream-50-g-123456"),
                            ("L'Oreal Paris", "https://www.purplle.com/product/l-oreal-paris-serum-30-ml"), ("The Face Shop", "https://www.purplle.com/product/the-face-shop-rice-mask")):
            with self.subTest(brand=brand):
                self.assertTrue(P.brand_in(brand, P.slug_text(link)))
        self.assertFalse(P.brand_in("Rom&nd", P.slug_text("https://www.nykaa.com/roman-dial-watch/p/1")))
        self.assertEqual(P.coverage("Dr. Sheth's Ceramide Cream", "Dr. Sheth's", "dr sheth s ceramide cream 50 g"), (1.0, 1.0))

    def test_a_decimal_size_written_without_its_point_is_the_same_size(self):
        for size, words in (("0.16g", "brow pencil grey brown 016g qskwfy"), ("9.2ml", "hyper curl mascara very black 92ml abc"), ("3.9g", "creamy matte lipstick touch of spice 3 9 gm 3"),
                            ("6.1g", "city mini palette 61g xm")):
            ours = P.sizes_in(size)
            with self.subTest(size=size):
                self.assertEqual(P.size_verdict(ours, P.sizes_in(P.fix_sizes(words, ours))), "same")

    def test_another_size_stays_another_size(self):
        ours = P.sizes_in("9.2ml")
        for words in ("mascara 6 ml", "mascara 19 2 ml", "mascara 192ml"):
            with self.subTest(words=words):
                self.assertEqual(P.size_verdict(ours, P.sizes_in(P.fix_sizes(words, ours))), "different")
        self.assertEqual(P.fix_sizes("serum 50 ml", P.sizes_in("50ml")), "serum 50 ml")  # whole sizes are left alone

    def test_robots_rules(self):
        r = P.robots_rules("User-agent: Googlebot\nAllow: /\n\nUser-agent: *\nAllow: /\nDisallow: /*?q*\nDisallow: /search/\n")
        self.assertFalse(P.robots_allows(r, "https://www.tirabeauty.com/products?q=serum"))
        self.assertFalse(P.robots_allows(r, "https://www.nykaa.com/search/result"))
        self.assertTrue(P.robots_allows(r, "https://www.tirabeauty.com/product/serum-123456"))
        self.assertTrue(P.robots_allows([], "https://x.com/anything"))


class Wishlists(unittest.TestCase):
    """The Wishlist column: visits that saved the product, counted like Views and Add to cart."""

    def setUp(self):
        self.old = (core.CON, R.price_catalogue)
        core.CON = duckdb.connect(":memory:")
        core.CON.execute("CREATE TABLE events_clean (session_id VARCHAR, event_name VARCHAR, event_key VARCHAR, product_name VARCHAR, path VARCHAR, ts_ist TIMESTAMP, is_excluded BOOLEAN)")
        R.price_catalogue = lambda: [{"product_id": "RS/1", "name": "Brand X Glow Serum", "brand": "Brand X", "size": "30ml"}]

    def tearDown(self):
        core.CON, R.price_catalogue = self.old

    def add(self, visit, event, name="Brand X Glow Serum", path="/", day="2026-12-10", excluded=False):
        core.CON.execute("INSERT INTO events_clean VALUES (?, ?, 'wishlist', ?, ?, ?, ?)", [visit, event, name, path, f"{day} 10:00:00", excluded])

    def test_visits_that_saved_the_product(self):
        self.add("a", "added_to_wishlist")
        self.add("a", "moved_cart_item_to_wishlist")  # the same visit counts once
        self.add("b", "moved_cart_item_to_wishlist")
        self.add("c", "added_to_wishlist", name="Product", path="/products/glow--rs-1")  # placeholder name: the page says which
        self.add("d", "removed_from_wishlist")
        self.add("e", "added_to_wishlist", day="2026-11-01")
        self.add("f", "added_to_wishlist", excluded=True)
        self.assertEqual(R._demand("2026-12-01", "2026-12-31", False)["RS/1"]["wishlists"], 3)
        self.assertEqual(R._demand("2026-12-01", "2026-12-31", True)["RS/1"]["wishlists"], 4)


class RunAndScreen(unittest.TestCase):
    """The run's reading step, what each shop column says, and your decisions: an in-memory database, no network."""
    P1 = {"product_id": "P1", "name": "Brand X Glow Serum", "brand": "Brand X", "category": "Face", "type": "Serum", "size": "30ml", "mrp": 1200.0, "price": 1000.0, "link": None, "barcode": None, "image": None}
    URL = "https://www.nykaa.com/brand-x-glow-serum/p/1"

    def setUp(self):
        self.old = (core.CON, R.price_catalogue, P.fetch, P.read, P.pause)
        core.CON = duckdb.connect(":memory:")
        R.price_init(core.CON)
        R.price_catalogue = lambda: [self.P1]
        P.pause = lambda: None
        self.answers = []  # what each page read gives, in order: a price, None for a sold-out page without one, or an exception
        P.fetch = lambda url, timeout=40: "page"
        P.read = self.read
        R._save_match("P1", "nykaa", url=self.URL, status="matched", method="sheet", confidence=1.0, matched_name=None)

    def tearDown(self):
        core.CON, R.price_catalogue, P.fetch, P.read, P.pause = self.old

    def read(self, site, body):
        a = self.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return {"name": "Brand X Glow Serum", "price": a, "mrp": 1200.0, "offer_price": None, "in_stock": a is not None, "stock_qty": None, "size": "30ml", "discount": None, "ean": None, "variants": []}

    def run_once(self, *answers):
        self.answers = list(answers)
        run = core.CON.execute("INSERT INTO price_runs (started_at, status, sites) VALUES (now(), 'running', 'nykaa') RETURNING run_id").fetchone()[0]
        R.PRICE_JOB.update(stop=False, sites={"nykaa": {"phase": "", "done": 0, "total": 0, "ok": 0, "failed": 0, "error": None}})
        R._run_site("nykaa", run, [self.P1], None)
        core.CON.execute("UPDATE price_runs SET status = 'done' WHERE run_id = ?", [run])
        return run

    def cell(self, site="nykaa"):
        return R._rows()[0]["sites"][site]

    def test_a_price_counts_even_when_out_of_stock(self):
        self.run_once(900.0)
        core.CON.execute("UPDATE price_snapshots SET in_stock = false")
        row = R._rows()[0]
        self.assertEqual((row["sites"]["nykaa"]["state"], row["cheapest_price"], row["gap"]), ("priced", 900.0, round(1000 / 900 - 1, 4)))
        self.assertNotIn("in_stock", row["sites"]["nykaa"])

    def test_the_last_price_stays_with_its_date_when_a_later_read_has_none(self):
        self.run_once(900.0)
        self.run_once(None)
        c = self.cell()
        self.assertEqual((c["state"], c["price"], c["earlier"]), ("priced", 900.0, True))

    def test_never_priced_is_not_available_and_never_looked_at_is_not_checked(self):
        self.assertEqual(self.cell()["state"], "unchecked")
        self.assertEqual(self.cell("tira")["state"], "unchecked")
        self.run_once(None)
        self.assertEqual(self.cell()["state"], "not_available")
        R._save_match("P1", "tira", url=None, status="none", method=None, confidence=0, matched_name=None)
        self.assertEqual(self.cell("tira")["state"], "not_available")

    def test_a_failed_page_is_tried_once_more(self):
        self.run_once(RuntimeError("network"), 950.0)
        self.assertEqual(self.cell()["price"], 950.0)
        self.assertEqual(core.CON.execute("SELECT count(*) FROM price_snapshots").fetchone()[0], 1)

    def test_a_dead_link_is_forgotten_and_searched_again(self):
        self.run_once(P.PageGone("HTTP 404"))
        m = R._matches()[("P1", "nykaa")]
        self.assertEqual((m["status"], m["url"], m["rejected"], m["checked_at"]), ("none", None, [self.URL], None))

    def test_a_stopped_run_is_continued_not_repeated(self):
        run = self.run_once(900.0)
        core.CON.execute("UPDATE price_runs SET status = 'stopped' WHERE run_id = ?", [run])
        self.run_once()  # nothing left to read: reading a page would fail on the empty answer list
        self.assertEqual(core.CON.execute("SELECT count(*) FROM price_snapshots").fetchone()[0], 1)

    def test_not_sold_here_and_rejecting_one_of_several(self):
        cands = [{"url": self.URL, "score": 0.7}, {"url": self.URL + "2", "score": 0.6}]
        R._save_match("P1", "nykaa", url=self.URL, status="review", method="name", confidence=0.7, matched_name=None, candidates=cands)
        R.prices_match(R.MatchIn(product_id="P1", site="nykaa", action="reject", url=self.URL))
        self.assertEqual(self.cell()["state"], "review")          # one suggestion is left
        R.prices_match(R.MatchIn(product_id="P1", site="nykaa", action="notsold"))
        self.assertEqual(self.cell()["state"], "not_available")
        self.assertEqual(len(R._matches()[("P1", "nykaa")]["rejected"]), 2)

    def test_changes_and_history_leave_out_a_rejected_page(self):
        self.run_once(900.0)
        self.run_once(800.0)
        self.assertEqual([(c["before_price"], c["now_price"]) for c in R._changes()], [(900.0, 800.0)])
        self.assertEqual([p["price"] for p in R.prices_history("P1")["points"]], [900.0, 800.0])  # one point per reading
        self.assertEqual(len({p["run"] for p in R.prices_history("P1")["points"]}), 2)
        R.prices_match(R.MatchIn(product_id="P1", site="nykaa", action="reject", url=self.URL))
        self.assertEqual(R._changes(), [])
        self.assertEqual(R.prices_history("P1")["points"], [])


class OneProduct(unittest.TestCase):
    """The Refresh button of one product: an in-memory database, no network."""
    P1 = RunAndScreen.P1
    P2 = dict(P1, product_id="P2", name="Brand X Night Cream")
    URL = "https://www.nykaa.com/brand-x-glow-serum/p/1"
    URL2 = "https://www.nykaa.com/brand-x-night-cream/p/2"

    def setUp(self):
        self.old = (core.CON, R.price_catalogue, P.fetch, P.read, P.pause, P.sitemap_urls)
        core.CON = duckdb.connect(":memory:")
        R.price_init(core.CON)
        R.price_catalogue = lambda: [self.P1, self.P2]
        P.pause = lambda: None
        self.fetched = []
        self.during = None  # called while a page is being read; may raise what the site would answer
        P.fetch = self.fetch
        P.read = lambda site, body: {"name": "Brand X Glow Serum", "price": 900.0, "mrp": 1200.0, "offer_price": None, "in_stock": True, "stock_qty": None, "size": "30ml",
                                     "discount": None, "ean": None, "variants": []}
        P.sitemap_urls = self.no_sitemap
        self.match("P1", self.URL)
        self.match("P2", self.URL2)

    def tearDown(self):
        core.CON, R.price_catalogue, P.fetch, P.read, P.pause, P.sitemap_urls = self.old

    def fetch(self, url, timeout=40):
        self.fetched.append(url)
        if self.during:
            self.during()
        return "page"

    def no_sitemap(self, site, **k):
        raise RuntimeError("HTTP 503")

    def match(self, pid, url):
        R._save_match(pid, "nykaa", url=url, status="matched", method="sheet", confidence=1.0, matched_name=None)

    def missing(self, status="none", method=None):
        R._save_match("P1", "nykaa", url=None, status=status, method=method, confidence=0, matched_name=None)

    def stored_list(self):  # a site product list far older than a week
        core.CON.execute("INSERT INTO price_index VALUES ('nykaa', ?, 'brand x glow serum 30ml', TIMESTAMP '2000-01-01')", [self.URL])

    def refresh(self, pid="P1"):
        job = R.start_price_run(["nykaa"], product_id=pid, wait=True)
        self.assertIsNone(job["error"])
        return job["sites"]["nykaa"]["result"]

    def test_only_that_product_is_read(self):
        self.assertEqual(self.refresh(), {"state": "priced", "price": 900.0})
        self.assertEqual(self.fetched, [self.URL])
        for table in ("price_snapshots", "price_own"):
            self.assertEqual(core.CON.execute(f"SELECT DISTINCT product_id FROM {table}").fetchall(), [("P1",)])

    def test_it_is_logged_but_is_not_the_last_full_refresh(self):
        self.refresh()
        self.assertIsNone(R.prices_status()["last_run"])
        run = R.prices_runs()["runs"][0]
        self.assertEqual((run["product"], run["sites"], run["status"]), (self.P1["name"], "nykaa", "done"))

    def test_a_missing_match_is_searched_at_once_in_the_stored_list(self):
        self.missing()  # looked for a moment ago: a full refresh would wait a week
        self.stored_list()
        self.assertEqual(self.refresh()["state"], "priced")  # the sitemap is not downloaded (it would fail)
        self.assertEqual(R._matches()[("P1", "nykaa")]["url"], self.URL)

    def test_not_sold_here_stays(self):
        self.missing("rejected", "you")
        self.stored_list()
        self.assertEqual(self.refresh()["state"], "not_found")
        self.assertEqual(self.fetched, [])

    def test_a_decision_made_during_the_run_is_kept(self):
        decide = lambda: R.prices_match(R.MatchIn(product_id="P1", site="nykaa", action="notsold"))
        for answer in (None, P.PageGone("HTTP 404")):  # the page is read fine / is gone
            with self.subTest(answer=answer):
                self.match("P1", self.URL)

                def during(answer=answer):
                    decide()
                    if answer:
                        raise answer
                self.during = during
                self.refresh()
                m = R._matches()[("P1", "nykaa")]
                self.assertEqual((m["status"], m["method"]), ("rejected", "you"))

    def test_a_refusal_is_reported_at_once(self):
        def refuse():
            raise P.Blocked("HTTP 429")
        self.during = refuse
        with mock.patch.object(R.time, "sleep") as sleep:
            got = self.refresh()
        self.assertEqual(got["state"], "failed")
        self.assertIn("blocked", got["detail"])
        self.assertEqual((len(self.fetched), sleep.call_count), (1, 0))
        self.assertEqual(R.prices_runs()["runs"][0]["status"], "done with problems")

    def test_a_stopped_full_refresh_is_still_continued(self):
        R.start_price_run(["nykaa"], wait=True)
        core.CON.execute("UPDATE price_runs SET status = 'stopped'")
        self.refresh()
        self.fetched.clear()
        R.start_price_run(["nykaa"], wait=True)
        self.assertEqual(self.fetched, [])  # both were read by the stopped run

    def test_an_unknown_product_is_refused(self):
        with self.assertRaises(HTTPException) as e:
            R.prices_refresh(product_id="nope")
        self.assertEqual(e.exception.status_code, 404)
        self.assertFalse(R.PRICE_JOB["running"])


if __name__ == "__main__":
    unittest.main()


class CompareOfferRules(unittest.TestCase):
    def test_compare_sends_the_offer_rules(self):
        with mock.patch.object(R, "_rows", return_value=[]):
            rules = R.prices_compare()["offer_rules"]
        self.assertEqual({c["code"] for c in rules["coupons"]}, {"NEW15", "GLO10", "FLAT150", "FLAT300", "FLAT500", "APP10"})
        self.assertEqual((rules["online_percent"], rules["app_percent"], rules["fees"]["below"]), (5, 10, 299))

    def test_our_price_after_the_chosen_offers(self):
        self.assertEqual(R._our_price(332.0, R._offers("none")), 332.0)
        self.assertEqual(R._our_price(332.0, R._offers("new15,online,app")), 241.0)  # 282, online 5% = 14 -> 268, app 10% = 27 -> 241
        self.assertEqual(R._our_price(332.0, R._offers("new15,fees,online,app")), 275.0)
        self.assertEqual(R._our_price(250.0, R._offers("new15")), 250.0)                    # under the New 15 minimum
        self.assertEqual(R._our_price(1200.0, R._offers("flat150")), 1050.0)


class MyntraList(unittest.TestCase):
    """Myntra's list is huge, so only our brands' pages are stored; a one-product run must not call a product "not found" when its brand is not in the list."""
    P1 = RunAndScreen.P1
    A = "https://www.myntra.com/Serum/Brand+X/Brand-X-Glow-Serum-30-ml/111111/buy"
    B = "https://www.myntra.com/Shirts/Other/Other-Blue-Shirt/222222/buy"

    def setUp(self):
        self.old = (core.CON, R.price_catalogue, P.fetch, P.read, P.pause, P.sitemap_urls)
        core.CON = duckdb.connect(":memory:")
        R.price_init(core.CON)
        R.price_catalogue = lambda: [self.P1]
        P.pause = lambda: None
        P.fetch = lambda url, timeout=40: "page"
        P.read = lambda site, body: {"name": "Brand X Glow Serum", "price": 900.0, "mrp": 1200.0, "offer_price": None, "in_stock": True, "stock_qty": None, "size": "30ml",
                                     "discount": None, "ean": None, "variants": []}
        self.reads = []
        P.sitemap_urls = self.sitemap

    def tearDown(self):
        core.CON, R.price_catalogue, P.fetch, P.read, P.pause, P.sitemap_urls = self.old

    def sitemap(self, site, progress=None, stop=None, keep=None):
        self.reads.append(keep)
        return [u for u in (self.A, self.B) if keep is None or keep(u)]

    def index(self, keys, reuse=False):
        return R._index("myntra", lambda **k: None, lambda: False, reuse=reuse, keys=keys)

    def stored(self):
        return sorted(r[0] for r in core.CON.execute("SELECT url FROM price_index WHERE site = 'myntra'").fetchall())

    def test_only_the_pages_of_our_brands_are_stored(self):
        self.assertEqual(self.index(["brandx"]), 1)
        self.assertEqual(self.stored(), [self.A])
        self.assertEqual(R._covered("myntra"), {"brandx"})
        self.assertIsNone(R._covered("nykaa"))  # the other sites keep their whole list

    def test_the_list_is_read_again_only_for_a_new_brand_or_after_a_week(self):
        self.index(["brandx"])
        self.index(["brandx"])
        self.assertEqual(len(self.reads), 1)
        self.index(["brandx"], reuse=True)  # a one-product run uses what is stored
        self.index(["brandx", "other"], reuse=True)
        self.assertEqual(len(self.reads), 1)
        self.index(["brandx", "other"])     # a full run: a brand was added
        self.assertEqual((len(self.reads), self.stored()), (2, [self.A, self.B]))
        core.CON.execute("UPDATE price_index SET fetched_at = TIMESTAMP '2000-01-01'")
        self.index(["brandx", "other"])
        self.assertEqual(len(self.reads), 3)

    def refresh(self):
        job = R.start_price_run(["myntra"], product_id="P1", wait=True)
        self.assertIsNone(job["error"])
        return job["sites"]["myntra"]["result"]

    def test_a_one_product_refresh_finds_and_prices_it_on_myntra(self):
        self.assertEqual(self.refresh(), {"state": "priced", "price": 900.0})
        m = R._matches()[("P1", "myntra")]
        self.assertEqual((m["status"], m["url"]), ("matched", self.A))
        self.assertEqual(R._rows()[0]["sites"]["myntra"]["price"], 900.0)

    def test_a_brand_missing_from_the_stored_list_is_not_called_not_found(self):
        self.index(["other"])  # the list was built before Brand X was in the catalogue
        before = len(self.reads)
        res = self.refresh()
        self.assertEqual(res["state"], "failed")
        self.assertIn("product list does not have the brand", res["detail"])
        self.assertNotIn(("P1", "myntra"), R._matches())  # nothing was concluded
        self.assertEqual(len(self.reads), before)          # and nobody waited for a 20 minute read
