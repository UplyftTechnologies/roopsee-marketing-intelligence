"""Real Time: sessions built from made-up event rows. Nothing here reaches Supabase.

Run:  .venv/Scripts/python -m unittest tests.test_realtime -v
"""
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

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

    def test_newest_activity_first_and_payload_session_id_fallback(self):
        out = build([row("a", 0), row("b", 30, session="", extra={"sessionId": "from-payload"})])
        self.assertEqual([s["session_id"] for s in out["sessions"]], ["from-payload", "s1"])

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


if __name__ == "__main__":
    unittest.main()
