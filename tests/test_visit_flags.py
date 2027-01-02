"""The definitions behind the blog, revisit and out-of-stock filters (mi/visit_flags.py), on a handful of made-up visits.

Run (from the project folder):   .venv\\Scripts\\python -m unittest tests.test_visit_flags -v
It needs no data file.
"""
import json
import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import duckdb  # noqa: E402

from mi import visit_flags  # noqa: E402

IST = timedelta(hours=5, minutes=30)


def build(events, sessions, orders=()):
    """events: (session, 'YYYY-MM-DD HH:MM' in IST, event name, path[, payload]); sessions: (id, user, visitor); orders: (user, session, delivered IST, valid)."""
    con = duckdb.connect()
    con.execute("SET TimeZone='Asia/Kolkata'")
    con.execute("CREATE TABLE events_base (id VARCHAR, session_id VARCHAR, ts TIMESTAMPTZ, ts_ist TIMESTAMP, path VARCHAR, event_name VARCHAR, is_dup BOOLEAN, product_name VARCHAR, brand VARCHAR)")
    con.execute("CREATE TABLE raw_event_log (id VARCHAR, extra_data JSON)")
    con.execute("CREATE TABLE sessions (session_id VARCHAR, user_id VARCHAR, visitor_key VARCHAR)")
    con.execute("CREATE TABLE orders_clean (user_id VARCHAR, session_id VARCHAR, delivered_at TIMESTAMPTZ, is_valid BOOLEAN)")
    utc = lambda s: (datetime.fromisoformat(s) - IST).isoformat() + "+00:00"
    for i, (session, at, name, path, *payload) in enumerate(events):
        d = payload[0] if payload else {}
        con.execute("INSERT INTO events_base VALUES (?, ?, ?, ?, ?, ?, false, ?, ?)", [str(i), session, utc(at), at, path, name, d.get("product_name"), d.get("brand")])
        con.execute("INSERT INTO raw_event_log VALUES (?, ?)", [str(i), json.dumps(d)])
    for row in sessions:
        con.execute("INSERT INTO sessions VALUES (?, ?, ?)", list(row))
    for user, session, delivered, valid in orders:
        con.execute("INSERT INTO orders_clean VALUES (?, ?, ?, ?)", [user, session, delivered and utc(delivered), valid])
    con.execute(visit_flags.visit_flags_sql())
    return con


def flagged(con, flag):
    return {r[0] for r in con.execute(f"SELECT session_id FROM session_flags WHERE {flag}").fetchall()}


class Blog(unittest.TestCase):
    def test_an_article_counts_and_the_article_list_does_not(self):
        con = build([("list", "2026-12-01 10:00", "page_view_blog", "/blog"),
                     ("read", "2026-12-01 10:00", "blog_article_viewed", "/blog/oily-skin"),
                     ("old", "2026-12-01 10:00", "page_viewed", "/blog/oily-skin"),  # before the article event existed
                     ("done", "2026-12-01 10:00", "blog_article_finished", "/blog/oily-skin")],
                    [(s, None, s) for s in ("list", "read", "old", "done")])
        self.assertEqual(flagged(con, "f_blog"), {"read", "old", "done"})
        self.assertEqual(flagged(con, "f_blog_done"), {"done"})


class CameBack(unittest.TestCase):
    def test_returning_means_a_later_day(self):
        con = build([("a1", "2026-12-01 10:00", "page_view", "/"), ("a2", "2026-12-01 18:00", "page_view", "/"),
                     ("a3", "2026-12-02 09:00", "page_view", "/")],
                    [(s, None, "anita") for s in ("a1", "a2", "a3")])
        self.assertEqual(flagged(con, "f_returning"), {"a3"})

    def test_staying_past_midnight_is_not_coming_back(self):
        con = build([("n", "2026-12-01 23:55", "page_view", "/"), ("n", "2026-12-02 00:05", "page_view", "/")], [("n", None, "night")])
        self.assertEqual(flagged(con, "f_returning"), set())

    def test_one_session_id_used_again_days_later_is_coming_back(self):
        con = build([("long", "2026-12-01 10:00", "page_view", "/"), ("long", "2026-12-05 10:00", "page_view", "/")], [("long", None, "v")])
        self.assertEqual(flagged(con, "f_returning"), {"long"})

    def test_after_delivery_needs_a_visit_that_starts_after_it(self):
        events = [("before", "2026-12-01 10:00", "page_view", "/"),
                  ("during", "2026-12-03 11:50", "page_view", "/tracking/x"), ("during", "2026-12-03 12:10", "page_view", "/tracking/x"),
                  ("after", "2026-12-04 10:00", "page_view", "/"),
                  ("guest", "2026-12-04 10:00", "page_view", "/")]
        sessions = [("before", "u1", "v1"), ("during", "u1", "v1"), ("after", "u1", "v1"), ("guest", None, "v2")]
        con = build(events, sessions, [("u1", "before", "2026-12-03 12:00", True)])
        self.assertEqual(flagged(con, "f_after_delivery"), {"after"})

    def test_cancelled_and_undelivered_orders_are_not_deliveries(self):
        con = build([("s", "2026-12-04 10:00", "page_view", "/")], [("s", "u1", "v1")],
                    [("u1", None, "2026-12-03 12:00", False), ("u1", None, None, True)])
        self.assertEqual(flagged(con, "f_after_delivery"), set())


class CameBackAfter(unittest.TestCase):
    def test_the_first_return_is_put_in_its_bucket(self):
        # (person, second visit's time; the first visit ends 2026-12-01 10:00)
        cases = {"quick": ("2026-12-01 10:45", "under_6h"), "six": ("2026-12-01 16:00", "6h_to_24h"), "day": ("2026-12-02 10:00", "1d_to_3d"),
                 "three": ("2026-12-04 10:00", "3d_to_7d"), "week": ("2026-12-08 10:00", "over_7d")}
        events = [(f"{p}{i}", at, "page_view", "/") for p, (back, _) in cases.items() for i, at in ((1, "2026-12-01 10:00"), (2, back))]
        events.append(("quick3", "2026-12-20 10:00", "page_view", "/"))  # a later return does not change the first
        sessions = [(e[0], None, e[0].rstrip("123")) for e in events]
        con = build(events, sessions)
        self.assertEqual(dict(con.execute("SELECT person_key, bucket FROM user_returns").fetchall()), {p: b for p, (_, b) in cases.items()})

    def test_one_session_id_counts_and_a_new_id_within_30_minutes_does_not(self):
        con = build([("long", "2026-12-01 10:00", "page_view", "/"), ("long", "2026-12-03 10:00", "page_view", "/"),
                     ("a", "2026-12-01 10:00", "page_view", "/"), ("b", "2026-12-01 10:10", "page_view", "/")],
                    [("long", None, "v"), ("a", None, "w"), ("b", None, "w")])
        self.assertEqual(con.execute("SELECT person_key, bucket FROM user_returns").fetchall(), [("v", "1d_to_3d")])


class Tracking(unittest.TestCase):
    def test_tracking_and_tracking_link(self):
        con = build([("link", "2026-12-01 10:00", "page_view", "/tracking/abc"),
                     ("list", "2026-12-01 10:00", "page_view", "/"), ("list", "2026-12-01 10:02", "viewed_track_orders_list", "/tracking"),
                     ("modal", "2026-12-01 10:00", "viewed_order_history", "/"),
                     ("shop", "2026-12-01 10:00", "page_view", "/products")],
                    [(s, None, s) for s in ("link", "list", "modal", "shop")])
        self.assertEqual(flagged(con, "f_tracking"), {"link", "list", "modal"})
        self.assertEqual(flagged(con, "f_tracking_link"), {"link"})


class OutOfStock(unittest.TestCase):
    def test_views_are_kept_and_the_placeholder_name_is_not(self):
        serum = {"product_name": "Serum", "product_id": "RS/1", "brand": "B"}
        con = build([("s", "2026-12-01 10:00", "out_of_stock_viewed", "/products/1", serum),
                     ("s", "2026-12-01 10:05", "out_of_stock_viewed", "/products/1", serum),
                     ("p", "2026-12-01 10:00", "out_of_stock_viewed", "/products/2", {"product_name": "Product"})],
                    [("s", None, "s"), ("p", None, "p")])
        self.assertEqual(con.execute("SELECT name, product_id, count(*) FROM stock_views GROUP BY 1, 2").fetchall(), [("Serum", "RS/1", 2)])
        self.assertEqual(flagged(con, "f_oos"), {"s"})

    def test_the_name_the_site_sends_is_read_when_the_pipeline_has_none(self):
        con = build([("s", "2026-12-01 10:00", "page_view", "/")], [("s", None, "s")])
        con.execute("INSERT INTO events_base VALUES ('x', 's', now(), now(), '/products/1', 'out_of_stock_viewed', false, NULL, NULL)")
        con.execute("""INSERT INTO raw_event_log VALUES ('x', '{"product_name": "Toner", "product_id": "RS/2"}')""")
        con.execute(visit_flags.visit_flags_sql())
        self.assertEqual(con.execute("SELECT name, product_id FROM stock_views").fetchall(), [("Toner", "RS/2")])

    def test_every_visit_has_a_row_and_no_flag_is_missing(self):
        con = build([("s", "2026-12-01 10:00", "page_view", "/")], [("s", None, "s"), ("empty", None, "e")])
        nulls = " OR ".join(f"{f} IS NULL" for f in visit_flags.FLAGS)
        self.assertEqual(con.execute("SELECT count(*) FROM session_flags").fetchone()[0], 2)
        self.assertEqual(con.execute(f"SELECT count(*) FROM session_flags WHERE {nulls}").fetchone()[0], 0)


class Upgrade(unittest.TestCase):
    def test_tables_are_made_for_data_built_before_them(self):
        con = build([("s", "2026-12-01 10:00", "page_view", "/")], [("s", None, "s")])
        con.execute("DROP TABLE user_returns;")
        visit_flags.ensure(con)
        self.assertEqual(con.execute("SELECT count(*) FROM user_returns").fetchone()[0], 0)
        con.execute("DROP TABLE session_flags; DROP TABLE stock_views;")
        visit_flags.ensure(con)
        self.assertEqual(con.execute("SELECT count(*) FROM session_flags").fetchone()[0], 1)

    def test_nothing_happens_before_the_first_rebuild(self):
        con = duckdb.connect()
        visit_flags.ensure(con)
        self.assertEqual(con.execute("SELECT count(*) FROM information_schema.tables").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
