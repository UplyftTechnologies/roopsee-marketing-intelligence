"""The purchase flow between funnel steps, through a real rebuild of made-up events in memory.

Run:  .venv\\Scripts\\python -m unittest tests.test_funnel_flow -v
"""
import json
import unittest
from unittest.mock import patch

import duckdb

from mi import core, extract, transform
from mi.db import RAW_SCHEMAS, init_raw
from mi.overview import funnel_flow
from mi.sessions import session_ad_groups, session_ads, sessions
from tests.test_searches import event


class FunnelFlow(unittest.TestCase):
    def test_continued_dropped_and_what_they_did_instead(self):
        con = duckdb.connect()
        self.addCleanup(con.close)
        init_raw(con)
        events = [
            event("a1", "10:00:00", "product_viewed", session="buyer"), event("a2", "10:02:00", "add_to_cart", session="buyer"),
            event("a3", "10:01:00", search_term="Toner", session="buyer"),
            event("b1", "10:00:00", "product_viewed", session="searcher"), event("b2", "10:01:00", search_term="Serum", session="searcher"),
            event("b3", "10:02:00", "added_to_wishlist", session="searcher"),
            event("c1", "10:00:00", "product_viewed", session="gone"),
            event("c2", "10:03:00", "left_site_products", session="gone"), event("c3", "10:04:00", "slow_api", session="gone"),  # not things the person did
        ]
        extract._insert(con, "raw_event_log", extract._frame(events, RAW_SCHEMAS["raw_event_log"]), ignore=True)
        transform.run(con)
        with patch.object(core, "CON", con):
            flow = funnel_flow()
            steps = flow["steps"]
            self.assertEqual(flow["ordered"], 0)

            def opened(group, kind, value=""):
                spec = json.dumps({"step": 1, "group": group, "kind": kind, "value": value})
                return {r["session_id"] for r in sessions(flow=spec)["rows"]}

            self.assertEqual(opened("dropped", "all"), {"searcher", "gone"})
            self.assertEqual(opened("dropped", "none"), {"gone"})
            self.assertEqual(opened("dropped", "first", "search_performed"), {"searcher"})
            self.assertEqual(opened("dropped", "first", "added_to_wishlist"), set())
            self.assertEqual(opened("dropped", "did", "added_to_wishlist"), {"searcher"})
            self.assertEqual(opened("went", "first", "search_performed"), {"buyer"})
            self.assertEqual(opened("went", "none"), set())
            self.assertEqual(opened("dropped", "device", "Mobile"), {"searcher", "gone"})
            self.assertEqual(opened("dropped", "back"), set())
        self.assertEqual([s["from"] for s in steps][:2], ["Sessions", "Viewed a product"])
        view = steps[1]  # viewed a product -> added to cart
        self.assertEqual((view["reached"], view["continued"], view["dropped"], view["left"]), (3, 1, 2, 1))
        self.assertEqual(view["median_s"], 120)
        self.assertEqual(view["actions"], [{"action": "search_performed", "next": 1, "did": 1}, {"action": "added_to_wishlist", "next": 0, "did": 1}])
        self.assertEqual(sum(x["next"] for x in view["actions"]) + view["left"], view["dropped"])
        self.assertEqual(view["came_back"], 0)
        self.assertEqual((view["straight"], view["went_actions"]), (0, [{"action": "search_performed", "next": 1, "did": 1}]))

    def test_campaign_and_ad_set_lists_match_the_session_filters(self):
        con = duckdb.connect()
        self.addCleanup(con.close)
        init_raw(con)
        link = "https://roopsee.com/?utm_source=facebook&utm_medium=paid&utm_campaign={}&utm_term={}&utm_content={}"
        events = [event(f"e{n}", f"10:0{n}:00", "product_viewed", session=s) for n, s in enumerate(("one", "two", "three"))]
        for e, tags in zip(events, (("c1", "set1", "ad1"), ("c1", "set2", "ad2"), ("c2", "set3", "ad3"))):
            e["page_link"] = link.format(*tags)
        extract._insert(con, "raw_event_log", extract._frame(events, RAW_SCHEMAS["raw_event_log"]), ignore=True)
        transform.run(con)
        with patch.object(core, "CON", con):
            groups = session_ad_groups(campaign_id="c1")
            self.assertEqual({(x["id"], x["sessions"]) for x in groups["campaigns"]}, {("c1", 2), ("c2", 1)})
            self.assertEqual({x["id"] for x in groups["adsets"]}, {"set1", "set2"})
            self.assertEqual({x["ad_id"] for x in session_ads(campaign_id="c1")}, {"ad1", "ad2"})
            self.assertEqual({x["ad_id"] for x in session_ads(campaign_id="c1", adset="set2")}, {"ad2"})
            self.assertEqual(sessions(campaign_id="c1")["total"], 2)
            self.assertEqual(sessions(adset="set3")["total"], 1)


if __name__ == "__main__":
    unittest.main()
