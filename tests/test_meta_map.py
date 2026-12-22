"""The ad performance map: ad types and the numbers per ad, on made-up rows in memory.

Run:  .venv\\Scripts\\python -m unittest tests.test_meta_map -v
"""
import json
import os
import sys
import unittest
from pathlib import Path

os.environ["PRICES_SUPABASE_KEY"] = ""
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import duckdb  # noqa: E402
from fastapi import HTTPException  # noqa: E402

from mi import core, db  # noqa: E402
from mi import meta as meta_mod  # noqa: E402
from mi import meta_map as M  # noqa: E402


class Types(unittest.TestCase):
    def test_from_the_creative(self):
        self.assertEqual(M.ad_type({"object_type": "VIDEO", "video_id": "1"}, "x"), "video")
        self.assertEqual(M.ad_type({"object_type": "SHARE", "product_set_id": "9"}, "x"), "catalog")
        self.assertEqual(M.ad_type({"object_type": "SHARE"}, "Ad_carousel_korean"), "image")
        self.assertEqual(M.ad_type({"object_type": "SHARE"}, "Ad_Product_Catalog_Nov"), "catalog")

    def test_before_the_creative_is_synced(self):
        self.assertEqual((M.ad_type({}, "VID_AD_Mumbai"), M.ad_type({}, "New Sales Ad", "image"), M.ad_type({}, "New Sales Ad")), ("video", "image", "unknown"))

    def test_the_sync_asks_for_the_creative_kind_and_keeps_it(self):
        ents = []

        class Fake(meta_mod.MetaClient):
            def __init__(self):
                pass

            def pages(self, path, params):
                ents.append(params["fields"])
                return [{"id": "1", "name": "a", "creative": {"object_type": "VIDEO", "video_id": "7", "thumbnail_url": "t"}}] if path.endswith("/ads") else []

        got = Fake().entities("act_1")
        self.assertIn("object_type,video_id,product_set_id", ents[-1])
        self.assertEqual((got[0]["object_type"], got[0]["video_id"], got[0]["product_set_id"]), ("VIDEO", "7", None))
        self.assertTrue({"object_type", "video_id", "product_set_id"} <= set(db.RAW_SCHEMAS["raw_meta_entities"]))


class ArchivedAds(unittest.TestCase):
    def test_ads_with_spend_but_not_listed_are_asked_for_one_by_one(self):
        con = duckdb.connect(":memory:")
        db.init_raw(con)
        for ad in ("100001", "100002", "100003"):
            con.execute("INSERT INTO raw_meta_insights (account_id, date, ad_id, spend) VALUES ('act_1', '2026-11-01', ?, 5)", [ad])
        con.execute("INSERT INTO raw_meta_entities (account_id, entity_type, entity_id) VALUES ('act_1', 'ad', '100001')")
        asked = []

        class Fake(meta_mod.MetaClient):
            def __init__(self):
                self.base = "x"

            def _get(self, url, params=None, retries=5):
                asked.append(url)
                if url.endswith("100003"):
                    raise meta_mod.MetaError("gone")
                return {"id": url.rsplit("/", 1)[1], "name": "Old ad", "effective_status": "ARCHIVED", "creative": {"object_type": "VIDEO", "video_id": "9"}}

        self.assertEqual(meta_mod._unlisted_ads(Fake(), con, "act_1"), 1)
        self.assertEqual(asked, ["x/100002", "x/100003"])
        self.assertEqual(con.execute("SELECT name, effective_status, video_id FROM raw_meta_entities WHERE entity_id = '100002'").fetchall(), [("Old ad", "ARCHIVED", "9")])


class Map(unittest.TestCase):
    def setUp(self):
        self.old = core.CON
        core.CON = duckdb.connect(":memory:")
        db.init_raw(core.CON)
        c = core.CON
        for ad, day, spend, purchases in (("100001", "2026-11-01", 50.0, 1), ("100001", "2026-11-02", 70.0, 2), ("100002", "2026-11-02", 10.0, 0), ("100003", "2026-11-02", 0.0, 0)):
            acts = json.dumps([{"action_type": "video_view", "value": "40"}, {"action_type": "complete_registration", "value": "9"}, {"action_type": "omni_complete_registration", "value": "2"}]) if ad == "100001" else None
            c.execute("INSERT INTO raw_meta_insights (account_id, date, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name, spend, impressions, link_clicks, purchases, purchase_value, add_to_cart, landing_page_views, actions) "
                      "VALUES ('act_1', ?, 'c', 'Camp', 's', 'Set', ?, ?, ?, 100, 5, ?, ?, 3, 4, ?)", [day, ad, f"Ad {ad}", spend, purchases, purchases * 200.0, acts])
        c.execute("CREATE TABLE sessions (session_id VARCHAR, date_ist DATE, is_excluded BOOLEAN, f_cart BOOLEAN, f_product BOOLEAN, f_checkout BOOLEAN, f_quiz_start BOOLEAN, f_quiz_done BOOLEAN, is_bounce BOOLEAN)")
        c.execute("INSERT INTO sessions VALUES ('v1', DATE '2026-11-02', false, true, true, true, false, true, false), ('v2', DATE '2026-11-02', true, true, false, false, false, false, false), "
                  "('v3', DATE '2026-11-02', false, false, false, false, false, false, false), ('v4', DATE '2026-11-02', false, false, false, false, false, false, true), "
                  "('v5', DATE '2026-11-02', false, false, false, false, false, false, false)")
        c.execute("CREATE TABLE session_events (session_id VARCHAR, event_name VARCHAR)")
        c.execute("INSERT INTO session_events VALUES ('v5', 'clicked_quiz_option')")
        c.execute("CREATE TABLE session_attrib (session_id VARCHAR, ad_id VARCHAR, ad_match VARCHAR)")
        c.execute("INSERT INTO session_attrib VALUES ('v1', '100001', 'id'), ('v2', '100001', 'id'), ('v3', '100001', 'unmatched'), ('v4', '100001', 'name'), ('v5', '100001', 'id')")
        c.execute("CREATE TABLE orders_clean (credit_session_id VARCHAR, date_ist DATE, is_valid BOOLEAN, is_excluded BOOLEAN, revenue DOUBLE)")
        c.execute("INSERT INTO orders_clean VALUES ('v1', DATE '2026-11-03', true, false, 500), ('v1', DATE '2026-11-03', false, false, 999)")

    def tearDown(self):
        core.CON = self.old

    def test_one_row_per_ad_with_spend_with_both_sources(self):
        got = M.meta_map("2026-11-01", "2026-11-30")
        self.assertEqual([a["ad_id"] for a in got["ads"]], ["100001", "100002"])  # an ad without spend is not on the map
        a = got["ads"][0]
        self.assertEqual((a["spend"], a["purchases"], a["value"], a["atc"]), (120.0, 3, 600.0, 6))
        self.assertEqual((a["visits"], a["carts"], a["orders"], a["revenue"]), (3, 1, 1, 500.0))  # hidden and unmatched visits, invalid orders: left out
        self.assertEqual((a["engaged"], a["bounced"], a["quiz_started"], a["quiz_done"], a["product"], a["checkout_visits"]), (2, 1, 2, 1, 1, 1))  # answering counts as starting
        self.assertEqual((a["lpv"], a["video_views"], a["registrations"], a["messages"]), (8, 80, 4, 0))  # from actions; the "omni" total wins
        self.assertEqual((got["ads"][1]["video_views"], got["ads"][1]["quiz_done"]), (0, 0))
        self.assertEqual(M.meta_map("2026-11-01", "2026-11-30", True)["ads"][0]["visits"], 4)
        self.assertFalse(got["types_synced"])

    def test_day_by_day(self):
        days = M.meta_map_ad("100001", "2026-11-01", "2026-11-30")["days"]
        self.assertEqual([(d["date"], d["spend"], d["purchases"], d["orders"]) for d in days], [("2026-11-01", 50.0, 1, 0), ("2026-11-02", 70.0, 2, 0), ("2026-11-03", 0.0, 0, 1)])
        with self.assertRaises(HTTPException):
            M.meta_map_ad("999999", "2026-11-01", "2026-11-30")

    def test_without_meta_data(self):
        core.CON.execute("DELETE FROM raw_meta_insights")
        self.assertEqual(M.meta_map(), {"connected": False, "ads": []})
        self.assertEqual(M.meta_trend(), {"connected": False, "ads": []})


class Trend(Map):
    """The Ad trends tab: every ad day by day. Its days must add up to what the map says for the same ad."""

    def test_the_days_of_each_ad_add_up_to_the_map(self):
        trend = M.meta_trend("2026-11-01", "2026-11-30")
        mapped = {a["ad_id"]: a for a in M.meta_map("2026-11-01", "2026-11-30")["ads"]}
        self.assertEqual([a["ad_id"] for a in trend["ads"]], ["100001", "100002"])  # an ad without spend is not listed
        for ad in trend["ads"]:
            for k in ("spend", "impressions", "link_clicks", "lpv", "atc", "purchases", "value", "video_views", "registrations", "visits", "engaged", "bounced", "quiz_started",
                      "quiz_done", "product", "carts", "checkout_visits", "orders", "revenue"):
                self.assertAlmostEqual(sum(d[k] for d in ad["days"]), mapped[ad["ad_id"]][k], msg=(ad["ad_id"], k))
            self.assertEqual(ad["name"], mapped[ad["ad_id"]]["name"])

    def test_a_day_holds_meta_and_our_numbers_and_orders_land_on_their_own_day(self):
        days = {d["date"]: d for d in next(a for a in M.meta_trend("2026-11-01", "2026-11-30")["ads"] if a["ad_id"] == "100001")["days"]}
        self.assertEqual(sorted(days), ["2026-11-01", "2026-11-02", "2026-11-03"])
        self.assertEqual((days["2026-11-02"]["spend"], days["2026-11-02"]["purchases"], days["2026-11-02"]["visits"], days["2026-11-02"]["carts"]), (70.0, 2, 3, 1))
        self.assertEqual((days["2026-11-03"]["spend"], days["2026-11-03"]["orders"], days["2026-11-03"]["revenue"]), (0, 1, 500.0))  # an order on a day without spend still shows
        self.assertEqual((days["2026-11-01"]["visits"], days["2026-11-01"]["orders"], days["2026-11-01"]["reach"]), (0, 0, 0))

    def test_hidden_visits_come_back_when_asked_and_the_range_is_kept(self):
        a = next(a for a in M.meta_trend("2026-11-01", "2026-11-30", True)["ads"] if a["ad_id"] == "100001")
        self.assertEqual(sum(d["visits"] for d in a["days"]), 4)
        got = M.meta_trend()
        self.assertEqual((got["from"], got["to"]), ("2026-11-01", "2026-11-03"))  # no dates asked for: the days there are data for
        self.assertEqual((M.meta_trend("2026-11-02", "2026-11-02")["from"], len(M.meta_trend("2026-11-02", "2026-11-02")["ads"])), ("2026-11-02", 2))

    def test_without_the_site_tables_only_meta_numbers_show(self):
        for t in ("session_attrib", "sessions", "orders_clean"):
            core.CON.execute(f"DROP TABLE {t}")
        a = M.meta_trend("2026-11-01", "2026-11-30")["ads"][0]
        self.assertEqual((a["spend"], sum(d["purchases"] for d in a["days"]), sum(d["visits"] for d in a["days"])), (120.0, 3, 0))


if __name__ == "__main__":
    unittest.main()
