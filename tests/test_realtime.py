"""Real Time: sessions built from made-up event rows. Nothing here reaches Supabase.

Run:  .venv/Scripts/python -m unittest tests.test_realtime -v
"""
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import duckdb

from mi import realtime

T0 = datetime(2026, 12, 9, 10, 0, 0, tzinfo=timezone.utc)


def row(id, secs, name="page_viewed", session="s1", page="https://roopsee.com/", **kw):
    return {"id": id, "created_at": (T0 + timedelta(seconds=secs)).isoformat(), "event_name": name, "session_id": session, "visitor_id": f"v-{session}",
            "page_link": page, "device": "Mobile", "city": "Pune", "extra_data": kw.pop("extra", {}), **kw}


def build(rows, now_s=60, include=False, rules=()):
    events = [realtime._slim_event(r) for r in rows]
    with patch.object(realtime, "_rules", return_value=list(rules)):
        return realtime.build_sessions(events, T0 + timedelta(seconds=now_s), include)


class Sessions(unittest.TestCase):
    def test_groups_by_session_and_reads_the_furthest_step(self):
        out = build([row("a", 0), row("b", 5, "add_to_cart"), row("c", 9, "page_viewed_checkout"), row("d", 1, session="s2", page="https://roopsee.com/products")])
        by = {s["session_id"]: s for s in out["sessions"]}
        self.assertEqual(out["kpis"]["sessions"], 2)
        self.assertEqual((by["s1"]["stage_name"], by["s1"]["cart"], by["s1"]["checkout"], by["s1"]["ordered"]), ("Checkout", True, True, False))
        self.assertEqual(by["s2"]["stage_name"], "Browsing")
        self.assertEqual(out["kpis"]["carts"], 1)

    def test_live_means_an_event_in_the_last_five_minutes(self):
        out = build([row("a", 0), row("b", 0, session="old")], now_s=60)
        self.assertEqual(out["kpis"]["live"], 2)
        out = build([row("a", 0), row("b", 400, session="new")], now_s=420)
        self.assertEqual({s["session_id"]: s["live"] for s in out["sessions"]}, {"s1": False, "new": True})

    def test_repeats_within_two_seconds_count_once(self):
        out = build([row("a", 0, "ui_clicked"), row("b", 1, "ui_clicked"), row("c", 10, "ui_clicked")])
        self.assertEqual(out["sessions"][0]["events"], 2)

    def test_the_backend_copy_of_an_action_counts_once_however_late(self):
        out = build([row("a", 0, "clicked_payment_method", extra={"analytics_event_id": "evt-1"}),
                     row("b", 6, "clicked_payment_method", extra={"rawBody": {"analytics_event_id": "evt-1"}}),
                     row("c", 40, "clicked_payment_method", extra={"analytics_event_id": "evt-2"})])
        self.assertEqual(out["sessions"][0]["events"], 2)

    def test_a_page_exit_saved_twice_counts_once(self):
        got = realtime.session_events([row("a", 0, "left_site_home"), row("b", 4, "left_site_home", extra={"analytics_event_id": "evt-9"}),
                                       row("b2", 30, "left_site_home"),  # the same exit again, nothing in between: still a repeat
                                       row("s", 200, "page_scrolled"), row("c", 300, "left_site_home")])
        self.assertEqual([e["id"] for e in got], ["a", "s", "c"])
        self.assertIsNone(got[0]["tid"])

    def test_the_copy_with_the_score_is_kept(self):
        got = realtime.session_events([row("browser", 0, "page_viewed_product_detail", extra={"analytics_event_id": "evt-1"}),
                                       row("backend", 1, "page_viewed_product_detail", extra={"analytics_event_id": "evt-1", "productName": "Lip mask",
                                                                                              "product_match_score": 91})])
        self.assertEqual([(e["id"], e["score"]) for e in got], [("backend", 91.0)])

    def test_the_catch_all_click_beside_a_named_click_is_dropped(self):
        got = realtime.session_events([row("ui", 0, "ui_clicked", extra={"element": "button", "element_text": "Home"}), row("nav", 1, "clicked_nav_home"),
                                       row("faq", 60, "ui_clicked", extra={"element": "a", "element_text": "FAQs"})])
        self.assertEqual([e["id"] for e in got], ["nav", "faq"])

    def test_newest_activity_first_and_payload_session_id_fallback(self):
        out = build([row("a", 0), row("b", 30, session="", extra={"sessionId": "from-payload"})])
        self.assertEqual([s["session_id"] for s in out["sessions"]], ["from-payload", "s1"])

    def test_counts_session_starts_per_minute_in_india_time(self):
        out = build([row("a", 0), row("b", 20, session="s2"), row("c", 70, session="s3"), row("d", 130)], now_s=200)
        start = 15 * 60 + 30  # 10:00 UTC is 15:30 in India
        self.assertEqual(out["per_minute"], {start: 2, start + 1: 1})  # "d" belongs to s1, which had already started

    def test_internal_traffic_is_hidden_unless_asked_for(self):
        rows = [row("a", 0, page="https://roopsee.com/"), row("b", 0, session="dev", page="https://x.vercel.app/")]
        rules = [("rule", "dev_hosts")]
        self.assertEqual((build(rows, rules=rules)["total"], build(rows, rules=rules)["hidden_sessions"]), (1, 1))
        shown = build(rows, include=True, rules=rules)
        self.assertEqual((shown["total"], shown["kpis"]["sessions"]), (2, 1))  # shown in the list, still not counted in the totals

    def test_a_named_visitor_hides_all_their_sessions(self):
        a, b = row("a", 0, session="one", user_name="Test Tester"), row("b", 5, session="two")
        b["visitor_id"] = a["visitor_id"]
        out = build([a, b], rules=[("name", "test tester")])
        self.assertEqual(out["total"], 0)

    def test_a_session_comes_back_in_the_sessions_page_shape(self):
        rows = [row("a", 0, "page_viewed_product_detail", page="https://roopsee.com/products/serum", extra={"productName": "Serum", "price": 5}, value="9"),
                row("b", 1, "page_viewed_product_detail", page="https://roopsee.com/products/serum", extra={"productName": "Serum"}),  # a repeat within 2 seconds
                row("c", 30, "add_to_cart", page="https://roopsee.com/products/serum", extra={"productName": "Serum"})]
        got = realtime.session_events(rows)
        self.assertEqual([e["event_name"] for e in got], ["page_viewed_product_detail", "add_to_cart"])
        self.assertEqual((got[0]["event_key"], got[0]["page_type"], got[0]["product_name"], got[1]["event_key"]), ("product_view", "product", "Serum", "add_to_cart"))
        self.assertEqual(got[0]["raw"]["event_name"], "page_viewed_product_detail")
        self.assertIn("at", got[0])
        for field in ("details", "params", "score", "path", "amount", "search_term"):
            self.assertIn(field, got[0])

    def test_the_popup_asks_only_for_what_is_new(self):
        asked = []

        class Fake:
            def select(self, table, params):
                asked.append(dict(params))
                return [row("c", 30, "add_to_cart", page="https://roopsee.com/products/serum", extra={"productName": "Serum"})]
        known = {"events": {"a": {"session": "s1"}}, "as_of": T0, "error": None}
        after = (T0 + timedelta(seconds=20)).astimezone(realtime.IST).isoformat()
        with patch.object(realtime, "refresh", return_value=known), patch.object(realtime, "ReadOnlySupabase", Fake):
            got = realtime.realtime_session("s1", after=after)
            full = realtime.realtime_session("s1")
        self.assertEqual(asked[0]["created_at"], f"gte.{(T0 + timedelta(seconds=20) - realtime.OVERLAP).isoformat()}")
        self.assertNotIn("created_at", asked[1])
        self.assertTrue(got["incremental"])
        self.assertFalse(full["incremental"])
        self.assertEqual([e["id"] for e in got["events"]], ["c"])  # every event carries its id, so the page can merge without doubles

    def test_a_popup_with_nothing_new_gets_an_empty_list_not_an_error(self):
        class Fake:
            def select(self, table, params):
                return []
        known = {"events": {"a": {"session": "s1"}}, "as_of": T0, "error": None}
        with patch.object(realtime, "refresh", return_value=known), patch.object(realtime, "ReadOnlySupabase", Fake):
            self.assertEqual(realtime.realtime_session("s1", after=T0.isoformat())["events"], [])
            with self.assertRaises(realtime.HTTPException):
                realtime.realtime_session("s1")

    def test_after_is_read_also_when_the_plus_became_a_space(self):
        self.assertEqual(realtime._parse_after("2026-12-09T15:30:00 05:30"), T0)
        self.assertIsNone(realtime._parse_after("nonsense"))
        self.assertIsNone(realtime._parse_after(None))

    def test_campaign_adset_and_ad_names_from_the_link(self):
        dims = {"ads": {"111": {"ad_id": "111", "name": "Serum Reel", "adset_id": "22", "campaign_id": "9", "spend": 5},
                        "112": {"ad_id": "112", "name": "New Sales Ad", "adset_id": "22", "campaign_id": "9", "spend": 1},
                        "113": {"ad_id": "113", "name": "New Sales Ad", "adset_id": "23", "campaign_id": "9", "spend": 50}},
                "adsets": {"22": {"adset_id": "22", "name": "Women 25-34", "campaign_id": "9"}, "23": {"adset_id": "23", "name": "Broad", "campaign_id": "9"}},
                "camps": {"9": "Winter Sale"}}
        dims["ads_by_name"] = {"serum reel": [dims["ads"]["111"]], "new sales ad": [dims["ads"]["112"], dims["ads"]["113"]]}
        dims["adsets_by_name"] = {"women 25-34": [dims["adsets"]["22"]], "broad": [dims["adsets"]["23"]]}
        def names(*args):
            got = realtime.attribution(*args)
            return {k: got[k] for k in ("campaign", "adset", "ad")}

        self.assertEqual(names("111", "22", "9", dims), {"campaign": "Winter Sale", "adset": "Women 25-34", "ad": "Serum Reel"})  # Meta ids
        self.assertEqual(realtime.attribution("New Sales Ad", "women 25-34", None, dims)["ad"], "New Sales Ad")  # name shared by two ads: the one in that ad set
        self.assertEqual(realtime.attribution("New Sales Ad", "women 25-34", None, dims)["campaign"], "Winter Sale")
        self.assertEqual(names("999", "x", "Hand typed", dims), {"campaign": "Hand typed", "adset": "x", "ad": "999"})  # unknown: what the link said
        self.assertEqual(names(None, None, None, dims), {"campaign": None, "adset": None, "ad": None})

    def test_the_visit_uses_the_first_link_that_carries_the_tags(self):
        link = "https://roopsee.com/products?utm_source=ig&utm_campaign=Winter&utm_content=Reel&utm_term=Broad"
        out = build([row("a", 0, page="https://roopsee.com/"), row("b", 3, page=link), row("c", 9, page="https://roopsee.com/checkout")])
        s = out["sessions"][0]
        self.assertEqual((s["campaign"], s["adset"], s["ad"]), ("Winter", "Broad", "Reel"))

    def test_refresh_reads_only_new_events_with_a_small_overlap(self):
        calls = []

        def fake(sb, start):
            calls.append(start)
            return [row("a", 0)] if len(calls) == 1 else [row("a", 0), row("n", 20)]
        realtime._rt_state.update(day=None, events={}, cursor=None, as_of=None, pulled_at=0.0, error=None)
        today = datetime.now(realtime.IST)
        with patch.object(realtime, "_fetch", fake), patch.object(realtime, "ReadOnlySupabase", object), \
                patch.object(realtime, "_day_start", return_value=today.replace(hour=0, minute=0, second=0, microsecond=0)):
            realtime.refresh(force=True)
            realtime.refresh(force=True)
        self.assertEqual(len(realtime._rt_state["events"]), 2)  # "a" came twice and is stored once
        self.assertLess(calls[1] - today.replace(hour=0, minute=0, second=0, microsecond=0), timedelta(days=1))
        self.assertGreaterEqual(calls[1], calls[0])


class Names(unittest.TestCase):
    A, B, C, D = (f"{n}0000000-0000-0000-0000-000000000000" for n in "abcd")

    def setUp(self):
        realtime._people.clear()

    def rows(self):
        return [{"who": "Known user", "user_id": i} for i in (self.A, self.B, self.C, self.D)]

    def run_with(self, local, remote):
        asked = []

        class Fake:
            def select(self, table, params, retries=5):
                asked.append(params["id"])
                if remote is None:
                    raise RuntimeError("down")
                return remote
        rows = self.rows()
        with patch.object(realtime, "q", lambda sql, args: local), patch.object(realtime, "ReadOnlySupabase", Fake):
            realtime.name_rows(rows)
        return [r["who"] for r in rows], asked

    def test_name_from_the_account_then_phone_then_email(self):
        local = [{"id": self.A, "name": "Asha", "phone_no": "+91 98765 43210", "email": None},
                 {"id": self.B, "name": "", "phone_no": "+91 91234 56789", "email": "b@x.in"}]
        remote = [{"id": self.B, "name": None, "phone_no": "+91 91234 56789", "email": "b@x.in"},
                  {"id": self.C, "name": None, "phone_no": None, "email": "c@x.in"}]
        who, asked = self.run_with(local, remote)
        self.assertEqual(who, ["Asha", "9123456789", "c@x.in", "Known user"])
        self.assertNotIn(self.A, asked[0])  # already named in the local copy

    def test_a_failed_lookup_is_asked_again(self):
        self.assertEqual(self.run_with([], None)[0], ["Known user"] * 4)
        self.assertEqual(self.run_with([], [{"id": self.A, "name": "Asha"}])[0][0], "Asha")

    def test_the_local_lookup_reads_the_users_table(self):
        con = duckdb.connect()
        con.execute("CREATE TABLE raw_users(id VARCHAR, name VARCHAR, phone_no VARCHAR, email VARCHAR)")
        con.execute("INSERT INTO raw_users VALUES (?, 'Asha', NULL, NULL)", [self.A.upper()])

        def local(sql, args):
            cur = con.execute(sql, args)
            return [dict(zip([c[0] for c in cur.description], r)) for r in cur.fetchall()]
        rows = self.rows()[:1]
        with patch.object(realtime, "q", local):
            realtime.name_rows(rows)
        self.assertEqual(rows[0]["who"], "Asha")


class EarlierDays(unittest.TestCase):
    def setUp(self):
        realtime._past.clear()

    def ask(self, day, rows):
        calls = []

        def fake(sb, start, end=None):
            calls.append((start, end))
            return rows
        with patch.object(realtime, "_fetch", fake), patch.object(realtime, "ReadOnlySupabase", object), patch.object(realtime, "_rules", return_value=[]):
            return realtime.realtime(date=day), realtime.realtime(date=day), calls

    def test_a_day_is_read_once_between_its_two_midnights(self):
        first, again, calls = self.ask("2026-12-09", [row("a", 0), row("b", 70, session="s2")])
        start = datetime(2026, 12, 9, tzinfo=realtime.IST)
        self.assertEqual(calls, [(start, start + timedelta(days=1))])
        self.assertEqual((first["day"], first["today"], first["total"], again["total"]), ("2026-12-09", False, 2, 2))
        self.assertEqual((first["kpis"]["live"], any(s["live"] for s in first["sessions"])), (0, False))

    def test_only_a_few_days_are_kept(self):
        for n in range(1, realtime.KEEP_DAYS + 3):
            self.ask(f"2026-11-{n:02d}", [])
        self.assertEqual(len(realtime._past), realtime.KEEP_DAYS)

    def test_a_wrong_or_future_date_is_refused(self):
        for bad in ("yesterday", "2999-01-01"):
            with self.assertRaises(realtime.HTTPException) as c:
                realtime.realtime(date=bad)
            self.assertEqual(c.exception.status_code, 400)

    def test_todays_date_means_the_live_day(self):
        self.assertIsNone(realtime._parse_day(str(datetime.now(realtime.IST).date())))
        self.assertIsNone(realtime._parse_day(None))

    def test_one_days_pages_are_bounded_on_both_sides(self):
        start, end = realtime._bounds(datetime(2026, 12, 9).date())
        asked = []

        class Fake:
            def select(self, table, params):
                asked.append(params["created_at"])
                return []
        realtime._fetch(Fake(), start, end)
        self.assertEqual(asked, [[f"gte.{start.isoformat()}", f"lt.{end.isoformat()}"]])


if __name__ == "__main__":
    unittest.main()
