"""Ad placements read from links, and the Users filters: an in-memory database with made-up rows.

Run:  .venv\\Scripts\\python -m unittest tests.test_placements_filters -v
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

from mi import core  # noqa: E402
from mi import people as U  # noqa: E402
from mi import placements as P  # noqa: E402
from mi import transform  # noqa: E402
from mi.placement_sql import CUT, UNFILLED, placements_sql  # noqa: E402

SITE = "https://roopsee.com/?utm_source=ig&utm_medium=paid_social&utm_campaign=111&utm_term=222&utm_content=333"


class Fixture(unittest.TestCase):
    def setUp(self):
        self.old = core.CON
        core.CON = duckdb.connect(":memory:")
        core.CON.execute(transform.MACROS)

    def tearDown(self):
        core.CON = self.old


class Placements(Fixture):
    def build(self, links: dict):
        core.CON.execute("CREATE TABLE events_base (session_id VARCHAR, ts TIMESTAMP, id VARCHAR, page_link VARCHAR)")
        for sid, visit in links.items():
            for n, link in enumerate(visit):
                core.CON.execute("INSERT INTO events_base VALUES (?, TIMESTAMP '2026-12-01 10:00:00' + to_seconds(?), ?, ?)", [sid, n, f"{sid}-{n}", link])
        core.CON.execute(placements_sql())
        cur = core.CON.execute("SELECT * FROM session_ads")
        names = [c[0] for c in cur.description]
        return {r[0]: dict(zip(names, r)) for r in cur.fetchall()}

    def test_placement_and_ad_details_come_from_the_link(self):
        got = self.build({"a": [SITE + "&placement=Instagram_Reels&audience=new_audience&media_type=video&utm_ad_name=Glow+Ad", "https://roopsee.com/products"]})["a"]
        self.assertEqual((got["placement"], got["platform"], got["audience"], got["media_type"]), ("Instagram_Reels", "Instagram", "new_audience", "video"))
        self.assertEqual((got["adset_id"], got["ad_id"], got["ad_name"]), ("222", "333", "Glow Ad"))

    def test_the_first_value_of_the_visit_counts(self):
        got = self.build({"a": [SITE + "&placement=Facebook_Mobile_Feed", SITE + "&placement=Instagram_Feed"]})["a"]
        self.assertEqual(got["placement"], "Facebook_Mobile_Feed")

    def test_cut_off_and_unfilled_values_are_not_guessed(self):
        got = self.build({k: [SITE + f"&placement={v}"] for k, v in (("a", "Facebo"), ("b", "Facebook_"), ("c", "Facebook_Right"), ("d", "%7B%7Bplacement%7D%7D"),
                                                                    ("e", "Instagram_Explore"), ("f", "Instagram_Something_New"), ("g", "Others"))})
        self.assertEqual({k: got[k]["placement"] for k in "abcd"}, {"a": CUT, "b": CUT, "c": CUT, "d": UNFILLED})
        self.assertEqual({k: got[k]["placement"] for k in "efg"}, {"e": "Instagram_Explore", "f": "Instagram_Something_New", "g": "Others"})
        self.assertEqual((got["a"]["platform"], got["f"]["platform"]), ("Unknown", "Instagram"))

    def test_a_placement_written_in_utm_medium_is_read_and_blanked_values_are_ignored(self):
        got = self.build({"a": ["https://roopsee.com/?utm_medium=Facebook_Stories"], "b": [SITE + "&audience=--sanitized--"]})
        self.assertEqual(got["a"]["placement"], "Facebook_Stories")
        self.assertEqual((got["b"]["placement"], got["b"]["audience"]), (None, None))

    def test_labels(self):
        self.assertEqual((P.label("Instagram_Reels"), P.label(None), P.label(CUT)), ("Instagram Reels", "Not recorded", "Cut-off link"))
        self.assertEqual([o["label"] for o in P._distinct([{"value": "111111", "label": "Ad"}, {"value": "222222", "label": "Ad"}, {"value": "3", "label": "Other"}])],
                         ["Ad (…111111)", "Ad (…222222)", "Other"])


class UserFilters(Fixture):
    PEOPLE = [  # key, segment, state, device, app, sessions, orders, quiz sessions
        ("done", "Buyer", "Goa", "Mobile", False, 5, 1, 1),
        ("half", "Visitor", "Delhi", "Desktop", True, 1, 0, 0),
        ("none", "Cart, no checkout", None, None, False, 2, 0, 0),
    ]

    def setUp(self):
        super().setUp()
        core.CON.execute("""CREATE TABLE users_360 (person_key VARCHAR, segment VARCHAR, state VARCHAR, city VARCHAR, device VARCHAR, uses_app BOOLEAN, sessions INT, orders INT,
            quiz_sessions INT, cart_sessions INT, checkout_sessions INT, revenue DOUBLE, first_channel VARCHAR, first_campaign VARCHAR, gender VARCHAR, skin_type VARCHAR,
            age_bucket VARCHAR, delivery_pincode VARCHAR, is_registered BOOLEAN, has_saved_address BOOLEAN, product_sessions INT, first_seen TIMESTAMPTZ, last_seen TIMESTAMPTZ, is_excluded BOOLEAN, name VARCHAR, phone10 VARCHAR, email VARCHAR)""")
        for k, seg, state, device, app, sessions, orders, quiz in self.PEOPLE:
            core.CON.execute("INSERT INTO users_360 (person_key, segment, state, device, uses_app, sessions, orders, quiz_sessions, first_seen, last_seen, is_excluded, delivery_pincode) "
                             "VALUES (?, ?, ?, ?, ?, ?, ?, ?, TIMESTAMPTZ '2026-11-10 10:00:00+05:30', TIMESTAMPTZ '2026-11-20 10:00:00+05:30', false, ?)",
                             [k, seg, state, device, app, sessions, orders, quiz, "400607" if k == "done" else None])
        core.CON.execute("CREATE TABLE user_labels (person_key VARCHAR, label_key VARCHAR)")
        core.CON.execute("INSERT INTO user_labels VALUES ('half', 'quiz_dropped'), ('half', 'makeup_user'), ('done', 'price_mid')")

    def who(self, **filters):
        w, a = U._users_where(None, None, False, filters=filters)
        return sorted(r[0] for r in core.CON.execute(f"SELECT person_key FROM users_360 WHERE {w}", a).fetchall())

    def test_quiz(self):
        self.assertEqual((self.who(quiz=["completed"]), self.who(quiz=["unfinished"]), self.who(quiz=["never"])), (["done"], ["half"], ["none"]))
        self.assertEqual(self.who(quiz=["completed", "never"]), ["done", "none"])

    def test_any_within_a_filter_all_across_filters(self):
        self.assertEqual(self.who(state=["Goa", "Delhi"]), ["done", "half"])
        self.assertEqual(self.who(state=["Goa", "Delhi"], interest=["makeup_user"]), ["half"])
        self.assertEqual(self.who(segment=["Cart, no checkout"]), ["none"])  # a comma in a value is part of the value

    def test_unknown_device_app_ranges_dates_pincode(self):
        self.assertEqual(self.who(state=["__none"]), ["none"])
        self.assertEqual(self.who(device=["app"]), ["half"])
        self.assertEqual(self.who(device=["Mobile", "__none"]), ["done", "none"])
        self.assertEqual(self.who(sessions={"min": 2, "max": 4}), ["none"])
        self.assertEqual(self.who(orders={"min": "1"}), ["done"])
        self.assertEqual(self.who(first_seen={"from": "2026-11-11"}), [])
        self.assertEqual(self.who(pincode="4006"), ["done"])

    def test_switches_did_did_not_all_or_any(self):
        self.assertEqual(self.who(has=["quiz_done"]), ["done"])
        self.assertEqual(self.who(has=["quiz_start"], lacks=["quiz_done"]), ["half"])
        self.assertEqual(self.who(lacks=["order"]), ["half", "none"])
        self.assertEqual(self.who(has=["order", "label:makeup_user"]), [])
        self.assertEqual(self.who(has=["order", "label:makeup_user"], match="any"), ["done", "half"])
        self.assertEqual(self.who(lacks=["label:makeup_user"]), ["done", "none"])
        self.assertEqual(self.who(has=["pay"]), [])  # no visits table here: nobody, not an error

    def test_account_visit_pattern_and_last_seen(self):
        core.CON.execute("UPDATE users_360 SET is_registered = (person_key = 'done'), last_seen = CASE WHEN person_key = 'none' THEN now() - INTERVAL 60 DAY ELSE now() END")
        self.assertEqual((self.who(account=["registered"]), self.who(account=["anonymous"])), (["done"], ["half", "none"]))
        self.assertEqual((self.who(visits=["once"]), self.who(visits=["returned"])), (["half"], ["done", "none"]))
        self.assertEqual((self.who(lastseen=["week"]), self.who(lastseen=["older"])), (["done", "half"], ["none"]))
        w, a = U._users_where("2099-01-01", "2099-12-31", False, filters={"lastseen": ["older"]})  # the report dates do not hide them
        self.assertEqual(core.CON.execute(f"SELECT person_key FROM users_360 WHERE {w}", a).fetchall(), [("none",)])

    def test_had_event_and_visit_switches_leave_hidden_visits_out(self):
        core.CON.execute("CREATE TABLE sessions (session_id VARCHAR, user_id VARCHAR, visitor_key VARCHAR, is_excluded BOOLEAN, f_pay BOOLEAN, f_search BOOLEAN, date_ist DATE)")
        core.CON.execute("INSERT INTO sessions VALUES ('1', 'done', 'v1', false, true, false, current_date), ('2', NULL, 'half', true, true, false, current_date)")
        core.CON.execute("CREATE TABLE session_events (session_id VARCHAR, event_name VARCHAR)")
        core.CON.execute("INSERT INTO session_events VALUES ('1', 'clicked_pay_now'), ('2', 'clicked_pay_now')")
        self.assertEqual(self.who(has=["pay"]), ["done"])
        self.assertEqual(self.who(event="pay_now"), ["done"])
        self.assertEqual(self.who(lacks=["pay"]), ["half", "none"])
        w, a = U._users_where(None, None, True, filters={"has": ["pay"]})
        self.assertEqual(len(core.CON.execute(f"SELECT 1 FROM users_360 WHERE {w}", a).fetchall()), 2)

    def test_every_quick_view_is_a_valid_filter(self):
        for key, _, setting in U.F.VIEWS:
            with self.subTest(view=key):
                self.who(**setting)

    def test_values_are_never_run_as_sql_and_bad_filters_are_refused(self):
        self.assertEqual(self.who(state=["x' OR 1=1 --"]), [])
        for bad in ({"has": ["nope"]}, {"has": ["label:quiz_taker' OR 1=1"]}, {"match": "some"}, {"account": ["admin"]}, {"lastseen": ["never"]}, {"nope": 1}, {"quiz": ["x"]}, {"state": "Goa"}, {"sessions": {"min": "many"}}, {"first_seen": {"from": "soon"}}, {"pincode": "1' OR"}, {"sessions": {"between": 1}}):
            with self.subTest(bad=bad), self.assertRaises(HTTPException):
                w, a = U._users_where(None, None, False, filters=U.F.parse(json.dumps(bad)))
        with self.assertRaises(HTTPException):
            U.F.parse("[1]")


if __name__ == "__main__":
    unittest.main()
