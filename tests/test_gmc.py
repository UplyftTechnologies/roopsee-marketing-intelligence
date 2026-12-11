"""Merchant Center: report parsing, sync, the comparison and the price / health rows, with a made-up Google. Nothing here goes to the network.

Run:  .venv/Scripts/python -m unittest tests.test_gmc -v
"""
import unittest
from datetime import date, timedelta
from unittest.mock import patch

import duckdb

from fastapi import HTTPException

from mi import gmc, market, merchant
from mi.db import RAW_SCHEMAS

SETTINGS = {"account": "123", "key": gmc.ROOT / "no-such-key.json", "since": ""}


def table():
    con = duckdb.connect()
    for name in ("raw_gmc_performance", "raw_gmc_products", "raw_gmc_prices"):
        con.execute(f"CREATE TABLE {name} ({', '.join(f'{c} {t}' for c, t in RAW_SCHEMAS[name].items())})")
    return con


def money(rupees, currency="INR"):
    return {"amountMicros": str(int(rupees * 1_000_000)), "currencyCode": currency}


def product_row(offer="rs/1", status="ELIGIBLE", availability="IN_STOCK", potential="LOW", issues=()):
    return {"productView": {"offerId": offer, "title": "Serum", "brand": "Acme", "aggregatedReportingContextStatus": status, "availability": availability,
                            "clickPotential": potential, "price": money(500), "itemIssues": [{"type": {"code": c, "canonicalAttribute": a}} for c, a in issues]}}


def price_row(offer="rs/1", price=500, benchmark=400, currency="INR"):
    return {"priceCompetitivenessProductView": {"offerId": offer, "reportCountryCode": "IN", "price": money(price), "benchmarkPrice": money(benchmark, currency)}}


def api_row(day: date, offer="RS/1", clicks=1, country="IN", traffic="ORGANIC", title="Serum", brand="Acme"):
    """A row as Google sends it."""
    return {"productPerformanceView": {"date": {"year": day.year, "month": day.month, "day": day.day}, "offerId": offer, "title": title, "brand": brand,
                                       "categoryL1": "Health & Beauty", "customerCountryCode": country, "marketingMethod": traffic,
                                       "clicks": str(clicks), "impressions": str(clicks * 10)}}


class Reply:
    def __init__(self, body, status=200):
        self.body, self.status_code, self.ok, self.text = body, status, status < 400, str(body)

    def json(self):
        return self.body


class Google:
    """Answers each request with the next reply."""
    def __init__(self, *replies):
        self.replies, self.sent = list(replies), []

    def post(self, url, json=None, timeout=None):
        self.sent.append((url, json))
        return self.replies.pop(0)


@patch.object(gmc, "settings", return_value=SETTINGS)
class Client(unittest.TestCase):
    def test_reads_every_page(self, _):
        d = date(2026, 12, 1)
        google = Google(Reply({"results": [api_row(d)], "nextPageToken": "t2"}), Reply({"results": [api_row(d, "RS/2")]}))
        rows = list(gmc.GmcClient(session=google).search(gmc.query(d, d)))
        self.assertEqual([gmc.parse(r)["offer_id"] for r in rows], ["RS/1", "RS/2"])
        self.assertTrue(google.sent[0][0].endswith("/reports/v1/accounts/123/reports:search"))
        self.assertNotIn("pageToken", google.sent[0][1])
        self.assertEqual(google.sent[1][1]["pageToken"], "t2")
        self.assertIn("WHERE date BETWEEN '2026-12-01' AND '2026-12-01'", google.sent[0][1]["query"])

    def test_parses_a_row(self, _):
        r = gmc.parse(api_row(date(2026, 3, 5), clicks=7))
        self.assertEqual((r["date"], r["clicks"], r["impressions"], r["country"]), ("2026-03-05", 7, 70, "IN"))

    def test_says_what_to_do_when_not_registered(self, _):
        google = Google(Reply({"error": {"message": "GCP project is not registered"}}, 401))
        with self.assertRaisesRegex(gmc.GmcError, "gmc register"):
            list(gmc.GmcClient(session=google).search("q"))

    def test_registration_goes_to_the_account(self, _):
        google = Google(Reply({"name": "accounts/123/developerRegistration"}))
        gmc.GmcClient(session=google).register("dev@example.com")
        url, body = google.sent[0]
        self.assertTrue(url.endswith("/accounts/v1/accounts/123/developerRegistration:registerGcp"))
        self.assertEqual(body, {"developerEmail": "dev@example.com"})

    def test_a_service_account_cannot_be_the_developer(self, _):
        with patch.object(gmc, "GmcClient") as client, patch("builtins.print"):
            self.assertEqual(gmc.cli(["register", "bot@p.iam.gserviceaccount.com"]), 2)
            client.assert_not_called()


class Source:
    """Answers each report with its own rows. `error` fails the clicks report, `broken` names a report that fails."""
    def __init__(self, rows=(), error=None, products=(), prices=(), broken=None):
        self.answers = {"product_performance_view": list(rows), "product_view": list(products), "price_competitiveness_product_view": list(prices)}
        self.error, self.broken, self.queries = error, broken, []

    def search(self, q, page_size=None):
        self.queries.append(q)
        view = q.split(" FROM ")[1].split()[0]
        if self.error:
            raise self.error
        if view == self.broken:
            raise gmc.GmcError("not allowed")
        return self.answers[view]


@patch.object(gmc, "settings", return_value=SETTINGS)
class Sync(unittest.TestCase):
    def test_re_reads_the_last_days_without_doubling_them(self, _):
        con, today = table(), date.today()
        old, new = today - timedelta(days=30), today - timedelta(days=2)
        with patch("builtins.print"):
            gmc.sync(con, client=Source([api_row(old, clicks=3), api_row(new, clicks=5)]))
            source = Source([api_row(new, clicks=6)])
            gmc.sync(con, client=source)
        self.assertEqual(con.execute("SELECT date, clicks FROM raw_gmc_performance ORDER BY date").fetchall(), [(old, 3), (new, 6)])
        self.assertIn(f"BETWEEN '{new - timedelta(days=gmc.LOOKBACK_DAYS)}'", source.queries[0])

    def test_a_failed_pull_keeps_the_old_data(self, _):
        con = table()
        with patch("builtins.print"):
            gmc.sync(con, client=Source([api_row(date.today(), clicks=4)]))
        with self.assertRaises(gmc.GmcError):
            gmc.sync(con, client=Source(error=gmc.GmcError("down")))
        gmc.record_error(con, gmc.GmcError("down"))
        self.assertEqual(con.execute("SELECT sum(clicks) FROM raw_gmc_performance").fetchone()[0], 4)
        self.assertEqual(con.execute("SELECT v FROM etl_meta WHERE k = 'gmc_last_error'").fetchone()[0], "down")


    def test_status_and_prices_are_replaced_and_one_failing_keeps_its_old_rows(self, _):
        con = table()
        with patch("builtins.print"):
            gmc.sync(con, client=Source([api_row(date.today())], products=[product_row("rs/1")], prices=[price_row("rs/1")]))
            gmc.sync(con, client=Source([api_row(date.today(), clicks=8)], products=[product_row("rs/2")], broken="price_competitiveness_product_view"))
        self.assertEqual(con.execute("SELECT offer_id FROM raw_gmc_products").fetchall(), [("rs/2",)])
        self.assertEqual(con.execute("SELECT offer_id, price, benchmark FROM raw_gmc_prices").fetchall(), [("rs/1", 500.0, 400.0)])
        self.assertEqual(con.execute("SELECT sum(clicks) FROM raw_gmc_performance").fetchone()[0], 8)
        self.assertIn("Price comparison was not updated", con.execute("SELECT v FROM etl_meta WHERE k = 'gmc_last_error'").fetchone()[0])

    def test_reads_issues_and_ignores_a_benchmark_in_another_currency(self, _):
        row = gmc.parse_product(product_row(issues=[("missing_value", "n:gtin"), ("missing_value", "n:gtin")]))
        self.assertEqual((row["issues"], row["price"]), ("missing value (gtin)", 500.0))
        self.assertIsNone(gmc.parse_price(price_row(currency="USD"))["benchmark"])


CATALOGUE = [{"product_id": "RS/1", "name": "Acme Glow Serum", "brand": "Acme", "type": "Serum", "link": "https://roopsee.com/p/1", "image": "https://img/1.jpg | https://img/2.jpg"}]


class Report(unittest.TestCase):
    def setUp(self):
        self.con = table()

    def add(self, day, offer="RS/1", clicks=1, country="IN", traffic="ORGANIC", brand="Acme", title="Serum"):
        self.con.execute("INSERT INTO raw_gmc_performance VALUES (?, ?, ?, ?, 'Health & Beauty', ?, ?, ?, ?)",
                         [day, offer, title, brand, country, traffic, clicks, clicks * 10])

    def report(self, **kw):
        def run(sql, params=None):
            cur = self.con.execute(sql, params or [])
            names = [c[0] for c in cur.description]
            return [dict(zip(names, r)) for r in cur.fetchall()]
        with patch.object(merchant, "q", run), patch.object(merchant, "one", lambda sql, params=None: run(sql, params)[0]), \
                patch.object(merchant, "price_catalogue", return_value=CATALOGUE):
            return getattr(merchant, kw.pop("call", "gmc_report"))(**kw)

    def test_compares_with_the_same_number_of_days_before(self):
        self.add(date(2026, 11, 1), clicks=1)  # first day pulled
        self.add(date(2026, 11, 25), "RS/1", 2)
        self.add(date(2026, 12, 3), "RS/1", 9, title="Serum 30ml", brand="ACME ")
        self.add(date(2026, 11, 26), "RS/2", 5, brand="Other", country="AE")
        self.add(date(2026, 12, 10), "RS/3", 0)
        d = self.report(date_from="2026-12-01", date_to="2026-12-10")
        self.assertEqual((d["from"], d["to"], d["prev_from"], d["prev_to"]), (date(2026, 12, 1), date(2026, 12, 10), date(2026, 11, 21), date(2026, 11, 30)))
        self.assertFalse(d["prev_partial"])
        products = {r["key"]: (r["name"], r["type"], r["clicks"], r["prev_clicks"]) for r in d["products"]}
        # RS/3 had no clicks at all; RS/1 takes its name and type from the catalogue
        self.assertEqual(products, {"rs/1": ("Acme Glow Serum", "Serum", 9, 2), "rs/2": ("Serum", "Not in catalogue", 0, 5)})
        self.assertEqual([(t["name"], t["clicks"], t["prev_clicks"]) for t in d["types"]], [("Serum", 9, 2), ("Not in catalogue", 0, 5)])
        self.assertEqual((d["totals"]["products"], d["totals"]["prev_products"]), (1, 2))
        self.assertEqual([(r["key"], r["clicks"], r["prev_clicks"]) for r in d["categories"]], [("Health & Beauty", 9, 7)])
        self.assertEqual([(r["key"], r["clicks"], r["prev_clicks"]) for r in d["countries"]], [("IN", 9, 2), ("AE", 0, 5)])
        self.assertEqual([(r["key"], r["clicks"], r["prev_clicks"]) for r in d["brands"]], [("acme", 9, 2), ("other", 0, 5)])
        self.assertEqual([r["name"] for r in d["brands"]], ["Acme", "Other"])  # spelled as the catalogue, then the feed, has it
        self.assertEqual((d["totals"]["clicks"], d["totals"]["prev_clicks"]), (9, 7))

    def test_every_day_is_listed_and_split_by_traffic(self):
        self.add(date(2026, 12, 1), clicks=3, traffic="ADS")
        self.add(date(2026, 12, 3), clicks=4)
        d = self.report()
        self.assertEqual([(r["date"].day, r["ads_clicks"], r["free_clicks"]) for r in d["daily"]], [(1, 3, 0), (2, 0, 0), (3, 0, 4)])

    def test_price_and_status_rows_match_the_catalogue_ignoring_case(self):
        self.add(date(2026, 12, 1), "rs/1", 6)
        self.con.execute("INSERT INTO raw_gmc_products VALUES ('rs/1', 'Serum', 'Acme', 'ELIGIBLE', 'LOW', 'IN_STOCK', 500, NULL)")
        self.con.execute("INSERT INTO raw_gmc_prices VALUES ('rs/1', 'IN', 500, 400)")
        (row,) = self.report(call="gmc_products")["rows"]
        self.assertEqual((row["id"], row["name"], row["image"], row["clicks"]), ("RS/1", "Acme Glow Serum", "https://img/1.jpg", 6))
        self.assertEqual((row["gap"], round(row["gap_share"], 2)), (100, 0.25))

    def test_traffic_filter(self):
        self.add(date(2026, 12, 1), clicks=3, traffic="ADS")
        self.add(date(2026, 12, 1), clicks=4)
        self.assertEqual(self.report(traffic="ADS")["totals"]["clicks"], 3)
        self.assertEqual(self.report(traffic="ORGANIC")["totals"]["clicks"], 4)
        self.assertEqual(self.report()["totals"]["clicks"], 7)

    def test_dates_stay_inside_the_data_and_a_short_history_is_flagged(self):
        self.add(date(2026, 12, 1))
        self.add(date(2026, 12, 8))
        d = self.report(date_from="2026-12-05", date_to="2026-12-11")  # nothing yet for the last three days
        self.assertEqual((d["from"], d["to"], d["prev_partial"]), (date(2026, 12, 5), date(2026, 12, 8), False))
        d = self.report()  # all time
        self.assertEqual((d["from"], d["to"], d["prev_partial"]), (date(2026, 12, 1), date(2026, 12, 8), True))

    def test_nothing_synced_yet(self):
        self.assertEqual(self.report(), {"ready": False})
        self.assertEqual(self.report(call="gmc_products"), {"ready": False, "rows": []})


def best(rank, before=0, own="NOT_IN_INVENTORY", brand_own="NOT_IN_INVENTORY", gtins=(), day=date(2026, 11, 30)):
    return {"bestSellersProductClusterView": {"reportDate": {"year": day.year, "month": day.month, "day": day.day}, "rank": str(rank), "previousRank": str(before),
                                              "title": f"Item {rank}", "brand": "Acme", "inventoryStatus": own, "brandInventoryStatus": brand_own,
                                              "variantGtins": list(gtins), "relativeDemand": "HIGH", "relativeDemandChange": "FLAT"}}


class Market:
    """A Google that answers each view with fixed rows."""
    def __init__(self, answers):
        self.answers, self.queries = answers, []

    def search(self, q, page_size=None, one_page=False):
        self.queries.append(q)
        return self.answers[q.split(" FROM ")[1].split()[0]]


@patch.object(market, "_country", return_value="IN")
class Popular(unittest.TestCase):
    def ask(self, client, call, **kw):
        with patch.object(market, "_client", return_value=client), patch.object(market, "_catalogue", return_value={"rs/1": {"product_id": "RS/1", "image": "https://img/1.jpg", "link": None, "brand": "Acme"}}), \
                patch.object(market, "price_catalogue", return_value=[{"product_id": "RS/1", "barcode": "8901234567890"}]):
            return getattr(market, call)(**kw)

    def test_ranks_availability_and_photos_by_barcode(self, _):
        client = Market({"best_sellers_product_cluster_view": [
            best(1, 1, own="IN_STOCK", gtins=["08901234567890"]), best(2, 3, brand_own="IN_STOCK"), best(3, 51), best(4, own="OUT_OF_STOCK")]})
        d = self.ask(client, "gmc_popular")
        self.assertEqual([(r["rank"], r["change"], r["status"]) for r in d["rows"]], [(1, 0, "yours"), (2, 1, "product"), (3, 48, "brand"), (4, None, "out")])
        self.assertEqual((d["rows"][0]["image"], d["rows"][0]["id"], d["rows"][1]["image"]), ("https://img/1.jpg", "RS/1", None))
        self.assertEqual((d["week"], d["weeks"][1]), (date(2026, 11, 30), date(2026, 11, 23)))
        self.assertIn("report_category_id = 473", client.queries[0])
        self.assertNotIn("report_date =", client.queries[0])

    def test_only_known_categories_and_real_dates_reach_the_query(self, _):
        for kw in ({"category": 1}, {"week": "2026-11-30' OR 1"}):
            with self.assertRaises(HTTPException):
                self.ask(Market({}), "gmc_popular", **kw)

    def test_competitors_follow_the_traffic_filter(self, _):
        me = {"domain": "roopsee.com", "isYourDomain": True, "rank": "5", "adsOrganicRatio": 0.5}
        client = Market({"competitive_visibility_competitor_view": [{"competitiveVisibilityCompetitorView": me}],
                         "competitive_visibility_top_merchant_view": [],
                         "competitive_visibility_benchmark_view": [{"competitiveVisibilityBenchmarkView": {"date": {"year": 2026, "month": 11, "day": 1},
                                                                                                           "yourDomainVisibilityTrend": 5}}]})
        d = self.ask(client, "gmc_competitors", traffic="ADS", date_from="2026-11-01", date_to="2026-11-28")
        self.assertEqual((d["similar"][0]["you"], d["similar"][0]["rank"], d["trend"][0]["you"]), (True, 5, 5))
        self.assertTrue(all("traffic_source = 'ADS'" in q and "BETWEEN '2026-11-01' AND '2026-11-28'" in q for q in client.queries))


if __name__ == "__main__":
    unittest.main()
