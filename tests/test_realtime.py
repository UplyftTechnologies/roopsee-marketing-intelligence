"""Real Time: sessions built from made-up event rows. Nothing here reaches Supabase.

Run:  .venv/Scripts/python -m unittest tests.test_realtime -v
"""
import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import duckdb

from mi import realtime

T0 = datetime(2026, 12, 9, 10, 0, 0, tzinfo=timezone.utc)

_no_catalogue = patch.object(realtime, "_catalogue", return_value=None)


def setUpModule():  # no test reads the real local copy's product catalogue; the price tests give their own
    _no_catalogue.start()


def tearDownModule():
    _no_catalogue.stop()


def row(id, secs, name="page_viewed", session="s1", page="https://roopsee.com/", **kw):
    return {"id": id, "created_at": (T0 + timedelta(seconds=secs)).isoformat(), "event_name": name, "session_id": session, "visitor_id": f"v-{session}",
            "page_link": page, "device": "Mobile", "city": "Pune", "extra_data": kw.pop("extra", {}), **kw}


def fake_catalogue():
    from mi.price_shoppers import _Catalogue
    rows = [{"product_id": "P1", "name": "Vitamin C Serum", "brand": "Acme", "price": 499}, {"product_id": "P2", "name": "Retinol Cream", "brand": "Acme", "price": 699}]
    with patch("mi.prices.price_catalogue", return_value=rows):
        return _Catalogue()


def build(rows, now_s=60, include=False, rules=(), people=None, earlier=None, catalogue=None):
    """`people`: account rows by user id (what the lookup would find); `earlier`: {"visitors": {...}, "users": {...}} the other pages already hide."""
    events = [realtime._slim_event(r) for r in rows]
    with patch.object(realtime, "_rules", return_value=list(rules)), patch.object(realtime, "_earlier", return_value=earlier or {"visitors": {}, "users": {}}), \
            patch.object(realtime, "_people_for", side_effect=lambda ids: {i: people[i] for i in ids if i in (people or {})}), \
            patch.dict(realtime._rules_fault, {"msg": None}), patch.object(realtime, "_catalogue", return_value=catalogue):
        return realtime.build_sessions(events, T0 + timedelta(seconds=now_s), include)


def why(out):
    return {s["session_id"]: s["excluded_why"] for s in out["sessions"] if s["is_excluded"]}


STAFF, TEAM = "aaaaaaaa-0000-0000-0000-000000000001", "bbbbbbbb-0000-0000-0000-000000000002"


class Sessions(unittest.TestCase):
    def setUp(self):
        realtime._prod_memo.clear()  # made-up sessions reuse ids from test to test

    def test_groups_by_session_and_reads_the_furthest_step(self):
        out = build([row("a", 0), row("b", 5, "add_to_cart"), row("c", 9, "page_viewed_checkout"), row("d", 1, session="s2", page="https://roopsee.com/products")])
        by = {s["session_id"]: s for s in out["sessions"]}
        self.assertEqual(out["kpis"]["sessions"], 2)
        self.assertEqual((by["s1"]["stage_name"], by["s1"]["cart"], by["s1"]["checkout"], by["s1"]["ordered"]), ("Checkout", True, True, False))
        self.assertEqual(by["s2"]["stage_name"], "Browsing")
        self.assertEqual(out["kpis"]["carts"], 1)

    def test_a_session_row_carries_its_visitor_ip_and_country(self):
        # the first one recorded in the visit, like the Sessions page; an event without one is skipped
        a, b, c = row("a", 0), row("b", 5, "add_to_cart", ip_address="1.2.3.4", country="IN"), row("c", 9, "ui_clicked", ip_address="5.6.7.8")
        got = build([a, b, c])["sessions"][0]
        self.assertEqual((got["visitor_id"], got["ip"], got["country"]), ("v-s1", "1.2.3.4", "IN"))
        bare = row("d", 0, session="s2")
        bare["visitor_id"] = ""
        got = build([bare])["sessions"][0]
        self.assertEqual((got["visitor_id"], got["ip"], got["country"]), (None, None, None))

    def test_live_means_an_event_in_the_last_five_minutes(self):
        out = build([row("a", 0), row("b", 0, session="old")], now_s=60)
        self.assertEqual(out["kpis"]["live"], 2)
        out = build([row("a", 0), row("b", 400, session="new")], now_s=420)
        self.assertEqual({s["session_id"]: s["live"] for s in out["sessions"]}, {"s1": False, "new": True})

    def test_repeats_within_two_seconds_count_once(self):
        out = build([row("a", 0, "ui_clicked"), row("b", 1, "ui_clicked"), row("c", 10, "ui_clicked")])
        self.assertEqual(out["sessions"][0]["events"], 2)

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

    def test_the_seeded_default_rules_all_flag_what_they_describe(self):
        from mi.transform import DEFAULT_RULES
        defaults = [(k, str(v).lower()) for k, v, _ in DEFAULT_RULES]
        people = {STAFF: {"name": "Dr Test", "role": "doctor", "email": "x@gmail.com"}, TEAM: {"name": "Ops", "role": "customer", "email": "ops@roopsee.com"},
                  "cccccccc-0000-0000-0000-000000000003": {"name": "Asha", "role": "customer", "email": "asha@gmail.com"}}
        rows = [row("1", 0, session="admin", page="https://roopsee.com/admin/orders"), row("2", 0, session="dev", page="https://x-git-y.vercel.app/"),
                row("3", 0, session="abroad", country="US"), row("4", 0, session="bot", browser="Mozilla/5.0 HeadlessChrome/120"),
                row("5", 0, session="staff", user_id=STAFF), row("6", 0, session="mail", user_id=TEAM),
                row("7", 0, session="qa", page="https://roopsee.com/?utm_source=qa_bot&utm_medium=test"),
                row("8", 0, session="real", user_id="cccccccc-0000-0000-0000-000000000003", country="IN")]
        out = build(rows, include=True, rules=defaults, people=people)
        self.assertEqual(why(out), {"admin": "rule:admin_pages", "dev": "rule:dev_hosts", "abroad": "rule:non_india", "bot": "rule:crawler_ua",
                                    "staff": "rule:staff_roles", "mail": "email:@roopsee.com", "qa": "source:qa_bot"})
        self.assertEqual(out["kpis"]["sessions"], 1)

    def test_the_rest_of_a_staff_members_visit_is_hidden_with_them(self):
        # one event carries the account, the same browser's other session has none, and the same account on another browser: all internal
        a, b, c = row("a", 0, session="one", user_id=STAFF), row("b", 5, session="two"), row("c", 9, session="three", user_id=STAFF)
        b["visitor_id"] = a["visitor_id"]
        out = build([a, b, c, row("d", 1, session="other")], include=True, rules=[("rule", "staff_roles")], people={STAFF: {"role": "admin"}})
        self.assertEqual(why(out), {"one": "rule:staff_roles", "two": "same visitor as an excluded one", "three": "rule:staff_roles"})
        d = build([row("a", 0, session="one", user_id=STAFF), row("b", 5, session="two", user_id=None, visitor_id="other-browser")], include=True, rules=[("user_id", STAFF)])
        self.assertEqual(sorted(why(d)), ["one"])

    def test_an_account_with_two_browsers_is_hidden_in_both(self):
        a = row("a", 0, session="one", user_id=STAFF)
        b = row("b", 5, session="two", user_id=STAFF)
        b["visitor_id"] = "second-browser"
        c = row("c", 9, session="three", user_id=None)
        c["visitor_id"] = "second-browser"
        out = build([a, b, c], include=True, rules=[("rule", "staff_roles")], people={STAFF: {"role": "rider"}})
        self.assertEqual(sorted(why(out)), ["one", "three", "two"])

    def test_a_name_seen_on_one_browser_hides_the_account_on_another(self):
        a, b = row("a", 0, session="one", user_id=STAFF, user_name="Test Tester"), row("b", 5, session="two", user_id=STAFF)
        b["visitor_id"] = "phone-browser"
        out = build([a, b], include=True, rules=[("name", "test tester")])
        self.assertEqual(why(out), {"one": "name:test tester", "two": "same account as an excluded one"})

    def test_email_phone_and_name_rules_use_the_account(self):
        people = {STAFF: {"name": "Ravi Kumar", "email": "Ravi@Agency.com", "phone_no": "+91 98765 43210", "role": "customer"}}
        for rule in (("email", "ravi@agency.com"), ("email", "@agency.com"), ("phone", "9876543210"), ("name", "ravi kumar"), ("any_text", "agency.com")):
            self.assertEqual(build([row("a", 0, user_id=STAFF)], include=True, rules=[rule], people=people)["sessions"][0]["is_excluded"], True, rule)
        self.assertFalse(build([row("a", 0, user_id=STAFF)], include=True, rules=[("email", "@other.com")], people=people)["sessions"][0]["is_excluded"])
        # a phone typed into the event itself
        self.assertTrue(build([row("a", 0, extra={"phone": "+91-98765-43210"})], include=True, rules=[("phone", "98765 43210")])["sessions"][0]["is_excluded"])

    def test_source_campaign_and_channel_rules_judge_the_visit(self):
        link = "https://roopsee.com/?utm_source=ig&utm_medium=paid&utm_campaign=Winter%20Sale&fbclid=1"
        for rule in (("source", "instagram"), ("campaign", "winter sale"), ("channel", "paid meta")):
            out = build([row("a", 0, page=link), row("b", 4, session="plain")], include=True, rules=[rule])
            self.assertEqual(why(out), {"s1": f"{rule[0]}:{rule[1]}"}, rule)
        self.assertEqual(build([row("a", 0)], rules=[("campaign", "(not set)")])["total"], 0)  # a visit with no campaign has "(not set)", as on the other pages

    def test_country_and_browser_rules_use_the_names_the_other_pages_use(self):
        self.assertTrue(build([row("a", 0, country="IN")], include=True, rules=[("country", "india")])["sessions"][0]["is_excluded"])
        self.assertTrue(build([row("a", 0, country="US")], include=True, rules=[("country", "united states")])["sessions"][0]["is_excluded"])
        ua = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36"
        self.assertTrue(build([row("a", 0, browser=ua)], include=True, rules=[("browser", "chrome")])["sessions"][0]["is_excluded"])
        self.assertTrue(build([row("a", 0, browser=ua + "; wv)")], include=True, rules=[("browser", "android webview")])["sessions"][0]["is_excluded"])
        self.assertFalse(build([row("a", 0, browser=ua)], include=True, rules=[("browser", "firefox")])["sessions"][0]["is_excluded"])

    def test_only_a_dev_server_with_a_port_is_a_dev_host(self):
        rules = [("rule", "dev_hosts")]
        for page, bad in (("http://localhost:5173/", True), ("http://127.0.0.1/", True), ("https://a.vercel.app/", True), ("http://localhost/", False), ("https://roopsee.com/", False)):
            self.assertEqual(build([row("a", 0, page=page)], include=True, rules=rules)["sessions"][0]["is_excluded"], bad, page)

    def test_who_the_other_pages_already_hide_stays_hidden_today(self):
        # flagged on an earlier day (for example by opening /admin): today's visit is anonymous and carries nothing to match
        earlier = {"visitors": {"v-old": "rule:admin_pages"}, "users": {STAFF: "rule:staff_roles"}}
        rows = [row("a", 0, session="old"), row("b", 0, session="acct", user_id=STAFF), row("c", 0, session="fine")]
        rows[0]["visitor_id"] = "v-old"
        out = build(rows, include=True, earlier=earlier)
        self.assertEqual(why(out), {"old": "earlier: rule:admin_pages", "acct": "earlier: rule:staff_roles"})
        self.assertEqual((out["kpis"]["sessions"], build(rows, earlier=earlier)["hidden_sessions"]), (1, 2))

    def test_unreadable_rules_fall_back_to_the_defaults_and_say_so(self):
        def broken(sql, args=()):
            raise RuntimeError("database is locked")
        with patch.object(realtime, "q", broken):
            got = realtime._rules()
            self.assertIn(("rule", "admin_pages"), got)
            self.assertIn("locked", realtime._rules_fault["msg"])
            events = [realtime._slim_event(r) for r in [row("a", 0, page="https://roopsee.com/admin"), row("b", 0, session="s2")]]
            with patch.object(realtime, "_earlier", return_value={"visitors": {}, "users": {}}), patch.object(realtime, "_people_for", return_value={}):
                out = realtime.build_sessions(events, T0 + timedelta(seconds=60))
        self.assertEqual((out["total"], out["hidden_sessions"]), (1, 1))  # /admin is hidden even though the list could not be read
        self.assertTrue(any("locked" in w for w in out["warnings"]))
        with patch.object(realtime, "q", lambda sql, args=(): [{"kind": "ip", "v": "9.9.9.9"}]):
            self.assertEqual(realtime._rules(), [("ip", "9.9.9.9")])
            self.assertIsNone(realtime._rules_fault["msg"])

    def test_a_failed_account_lookup_is_reported(self):
        events = [realtime._slim_event(row("a", 0, user_id=STAFF))]
        with patch.object(realtime, "_rules", return_value=[("rule", "staff_roles")]), patch.object(realtime, "_earlier", return_value={"visitors": {}, "users": {}}), \
                patch.object(realtime, "_people_for", return_value={}), patch.dict(realtime._rules_fault, {"msg": None}):
            out = realtime.build_sessions(events, T0 + timedelta(seconds=60))
        self.assertEqual(len(out["warnings"]), 1)
        self.assertIn("1 accounts", out["warnings"][0])

    def test_the_prices_column_lists_the_products_a_visit_touched(self):
        cat = fake_catalogue()
        rows = [row("a", 0, "page_viewed_product_detail", page="https://roopsee.com/products/p2", extra={"productName": "Retinol Cream"}),
                row("b", 20, "page_viewed_product_detail", page="https://roopsee.com/products/p1", extra={"productName": "Vitamin C Serum"}),
                row("c", 40, "add_to_cart", page="https://roopsee.com/products/p1", extra={"items": [{"item_id": "P1", "item_name": "Vitamin C Serum", "price": 479, "extra": "dropped"}]}),
                row("d", 50, "ui_clicked"), row("e", 5, session="plain")]
        out = build(rows, catalogue=cat)
        by = {s["session_id"]: s["products"] for s in out["sessions"]}
        self.assertEqual(by["plain"], [])
        got = by["s1"]  # the furthest step first
        self.assertEqual([(p["product_id"], p["did"], p["price"], p["price_source"]) for p in got], [("P1", "Added to cart", 479.0, "add to cart"), ("P2", "Viewed", None, None)])
        self.assertEqual(got[0]["name"], "Vitamin C Serum")
        self.assertEqual(got[0]["at"], (T0 + timedelta(seconds=40)).astimezone(realtime.IST).isoformat())  # the moment the pop-up compares, India time

    def test_a_wishlist_event_is_a_product_event(self):
        out = build([row("a", 0, "added_to_wishlist", extra={"productName": "Retinol Cream"})], catalogue=fake_catalogue())
        self.assertEqual([(p["product_id"], p["did"]) for p in out["sessions"][0]["products"]], [("P2", "Wishlist")])

    def test_no_catalogue_means_no_products_and_no_error(self):
        out = build([row("a", 0, "page_viewed_product_detail", extra={"productName": "Vitamin C Serum"})])
        self.assertEqual(out["sessions"][0]["products"], [])
        with patch("mi.price_shoppers.best_products", side_effect=RuntimeError("boom")):  # a failure in the price code never takes the page down
            out = build([row("a", 0, "page_viewed_product_detail", extra={"productName": "Vitamin C Serum"})], catalogue=fake_catalogue())
        self.assertEqual((out["total"], out["sessions"][0]["products"]), (1, []))

    def test_a_visit_is_matched_again_only_when_it_has_a_new_product_event(self):
        from mi import price_shoppers
        realtime._prod_memo.clear()
        cat = fake_catalogue()
        view = row("a", 0, "page_viewed_product_detail", extra={"productName": "Vitamin C Serum"})
        with patch("mi.price_shoppers.best_products", wraps=price_shoppers.best_products) as spy:
            first = build([view], catalogue=cat)
            again = build([view, row("z", 30, "ui_clicked")], catalogue=cat)  # no new product event
            self.assertEqual(spy.call_count, 1)
            self.assertEqual(first["sessions"][0]["products"], again["sessions"][0]["products"])
            more = build([view, row("b", 40, "add_to_cart", extra={"items": [{"item_id": "P1", "item_name": "Vitamin C Serum", "price": 5}]})], catalogue=cat)
            self.assertEqual(spy.call_count, 2)
        self.assertEqual(more["sessions"][0]["products"][0]["did"], "Added to cart")

    def test_the_popup_events_carry_their_products(self):
        rows = [row("a", 0, "page_viewed_product_detail", page="https://roopsee.com/products/p1", extra={"productName": "Vitamin C Serum"}),
                row("b", 30, "add_to_cart", extra={"items": [{"item_id": "P2", "item_name": "Retinol Cream", "price": 650}]}), row("c", 40, "ui_clicked")]
        with patch.object(realtime, "_catalogue", return_value=fake_catalogue()):
            got = realtime.session_events(rows, "s1")
        self.assertEqual([[(p["product_id"], p["price"]) for p in e.get("products", [])] for e in got], [[("P1", None)], [("P2", 650.0)], []])
        self.assertEqual(got[1]["at"], (T0 + timedelta(seconds=30)).astimezone(realtime.IST).isoformat())
        self.assertNotIn("products", realtime.session_events(rows, "s1")[0])  # no catalogue: no buttons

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
        con.execute("CREATE TABLE raw_users(id VARCHAR, name VARCHAR, phone_no VARCHAR, email VARCHAR, role VARCHAR)")
        con.execute("INSERT INTO raw_users VALUES (?, 'Asha', NULL, NULL, 'admin')", [self.A.upper()])

        def local(sql, args):
            cur = con.execute(sql, args)
            return [dict(zip([c[0] for c in cur.description], r)) for r in cur.fetchall()]
        rows = self.rows()[:1]
        with patch.object(realtime, "q", local):
            realtime.name_rows(rows)
        self.assertEqual(rows[0]["who"], "Asha")
        with patch.object(realtime, "q", local):
            self.assertEqual(realtime._people_for({self.A})[self.A]["role"], "admin")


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


DAY = datetime(2026, 12, 9).date()
DAY_START, DAY_END = realtime._bounds(DAY)


def day_row(id, hour, name="page_viewed", **kw):
    """An event in the middle of DAY (India time), as Supabase would answer it."""
    r = row(id, 0, name, **kw)
    r["created_at"] = (DAY_START + timedelta(hours=hour)).isoformat()
    return r


class LocalCopy(unittest.TestCase):
    """An earlier day comes from the local copy when it holds all of it, from Supabase otherwise (and always when a re-read is forced)."""

    def setUp(self):
        realtime._past.clear()
        realtime._prod_memo.clear()

    def local_db(self, rows, pulled=DAY_END + timedelta(hours=3)):
        con = duckdb.connect()
        con.execute("SET TimeZone='Asia/Kolkata'")
        con.execute("CREATE TABLE raw_event_log(id VARCHAR, session_id VARCHAR, visitor_id VARCHAR, user_id VARCHAR, user_name VARCHAR, event_name VARCHAR, page_link VARCHAR, "
                    "referrer VARCHAR, device VARCHAR, browser VARCHAR, city VARCHAR, region VARCHAR, country VARCHAR, ip_address VARCHAR, created_at TIMESTAMPTZ, value VARCHAR, extra_data JSON)")
        con.execute("CREATE TABLE etl_runs(step VARCHAR, finished_at TIMESTAMP)")
        if pulled:
            con.execute("INSERT INTO etl_runs VALUES ('extract:event_log', ?)", [pulled.astimezone().replace(tzinfo=None)])  # written as the computer's own clock
        for r in rows:
            con.execute("INSERT INTO raw_event_log (id, session_id, visitor_id, event_name, page_link, device, city, created_at, extra_data) VALUES (?,?,?,?,?,?,?,?,?)",
                        [r["id"], r["session_id"], r["visitor_id"], r["event_name"], r["page_link"], r["device"], r["city"], r["created_at"], json.dumps(r["extra_data"])])

        def local(sql, args=()):
            cur = con.execute(sql, list(args))
            return [dict(zip([c[0] for c in cur.description], r)) for r in cur.fetchall()]
        return local

    def read(self, local_rows, supabase_rows, count=None, pulled=DAY_END + timedelta(hours=3), force=False):
        """The day through the API. count: what Supabase says the day holds (default: as many as it would return); an Exception to refuse."""
        fetched, counted = [], []

        class Fake:
            def count(self, table, params, **kw):
                counted.append(params)
                n = len(supabase_rows) if count is None else count
                if isinstance(n, Exception):
                    raise n
                return n

            def select(self, table, params, **kw):
                return []

        def fetch(sb, start, end=None):
            fetched.append((start, end))
            return supabase_rows
        with patch.object(realtime, "q", self.local_db(local_rows, pulled)), patch.object(realtime, "_fetch", fetch), patch.object(realtime, "ReadOnlySupabase", Fake), \
                patch.object(realtime, "_rules", return_value=[]), patch.object(realtime, "_earlier", return_value={"visitors": {}, "users": {}}):
            out = realtime.realtime(date=str(DAY), refresh_now=force)
        return out, fetched, counted

    def test_a_complete_local_day_is_not_read_from_supabase(self):
        rows = [day_row("a", 9), day_row("b", 10, session="s2"), day_row("c", 11, "add_to_cart", extra={"productName": "Serum"})]
        out, fetched, counted = self.read(rows, rows)
        self.assertEqual((fetched, out["source"], out["total"], out["kpis"]["carts"]), ([], "local", 2, 1))
        self.assertEqual(len(counted), 1)  # one small count to prove nothing is missing

    def test_local_and_supabase_give_the_same_sessions(self):
        rows = [day_row("a", 9, page="https://roopsee.com/?utm_source=ig&utm_campaign=Winter"), day_row("b", 10, "add_to_cart", extra={"productName": "Serum", "city": "Pune"}),
                day_row("c", 11, session="s2", page="https://roopsee.com/products/x")]
        local, _, _ = self.read(rows, rows)
        realtime._past.clear()
        remote, fetched, _ = self.read(rows, rows, pulled=None)  # no pull logged: it has to come from Supabase
        self.assertEqual((local["source"], remote["source"], len(fetched)), ("local", "supabase", 1))
        for out in (local, remote):
            out.pop("source"), out.pop("as_of"), out.pop("server_now")
        self.assertEqual(local, remote)

    def test_a_day_the_local_copy_lacks_rows_of_comes_from_supabase(self):
        rows = [day_row("a", 9), day_row("b", 10, session="s2")]
        out, fetched, _ = self.read(rows[:1], rows)  # Supabase counts 2, the copy holds 1
        self.assertEqual((out["source"], len(fetched), out["total"]), ("supabase", 1, 2))

    def test_a_day_pulled_before_it_ended_comes_from_supabase(self):
        rows = [day_row("a", 9)]
        for pulled in (DAY_END - timedelta(hours=1), DAY_END + timedelta(minutes=5), None):  # during the day, and less than 10 minutes after midnight, and never
            realtime._past.clear()
            out, fetched, _ = self.read(rows, rows, pulled=pulled)
            self.assertEqual((out["source"], len(fetched)), ("supabase", 1), pulled)

    def test_a_day_the_local_copy_does_not_have_comes_from_supabase(self):
        out, fetched, _ = self.read([], [day_row("a", 9)])
        self.assertEqual((out["source"], len(fetched), out["total"]), ("supabase", 1, 1))

    def test_when_supabase_cannot_count_the_pull_time_decides(self):
        rows = [day_row("a", 9)]
        out, fetched, _ = self.read(rows, rows, count=RuntimeError("down"))
        self.assertEqual((out["source"], fetched), ("local", []))

    def test_a_forced_re_read_goes_to_supabase(self):
        rows = [day_row("a", 9)]
        out, fetched, counted = self.read(rows, rows, force=True)
        self.assertEqual((out["source"], len(fetched), counted), ("supabase", 1, []))

    def test_a_broken_local_copy_falls_back_to_supabase(self):
        def broken(sql, args=()):
            raise RuntimeError("database is locked")
        with patch.object(realtime, "q", broken), patch.object(realtime, "ReadOnlySupabase", object), patch.object(realtime, "_fetch", lambda sb, s, e=None: [day_row("a", 9)]):
            self.assertIsNone(realtime._local_day(DAY_START, DAY_END))

    def test_the_popup_of_a_local_day_still_reads_the_full_payload_from_supabase(self):
        # the local copy trims payloads, and the pop-up's raw data view should show the whole event
        rows = [day_row("a", 9, "page_viewed_product_detail", page="https://roopsee.com/products/serum", extra={"productName": "Serum"}), day_row("c", 11, session="s2")]
        self.assertEqual(self.read(rows, rows)[0]["source"], "local")
        asked = []

        class Fake:
            def select(self, table, params, **kw):
                asked.append(table)
                return [rows[0]]
        with patch.object(realtime, "ReadOnlySupabase", Fake):
            got = realtime.realtime_session("s1", date=str(DAY))
        self.assertEqual((asked, [e["id"] for e in got["events"]]), (["event_log"], ["a"]))


if __name__ == "__main__":
    unittest.main()
