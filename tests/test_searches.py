"""Searches report parity cases and local API filters."""

import unittest
from datetime import date, datetime, timezone
from unittest.mock import patch

import duckdb

from mi import core, extract, transform
from mi.db import RAW_SCHEMAS, init_raw
from mi.searches import searches

ACCOUNT = "3c731405-680c-409b-a6ea-e3f3b9291ab3"


def event(id, ts, name="search_performed", *, session="shop", device="Mobile", **extra):
    return {"id": id, "created_at": f"2026-10-01T{ts}+05:30", "event_name": name, "session_id": session,
            "visitor_id": f"browser-{session}" if session else "anonymous", "device": device,
            "page_link": "https://roopsee.com/products?sort=popular", "extra_data": extra}


EVENTS = [
    {**event("login", "00:00:00", "web_opened"), "user_id": ACCOUNT, "city": "Pune", "ip_address": "192.0.2.42"},
    event("api-copy", "00:00:01", analytics_event_id="evt-1", analytics_collector="api", search_term="Serum"),
    event("browser-copy", "00:00:02", analytics_event_id="evt-1", analytics_collector="browser", search_term="Serum", results_count=5),
    event("first-purple", "00:00:10", search_term="Purple toner", results_count=7),
    event("purple", "00:00:11", search_term="Purple toner", results_count=3),
    event("purple-signal", "00:01:11", "search_no_results_found", search_term="purple toner"),
    event("legacy", "00:02:00", "search_no_results_found", search_term="Legacy"),
    event("old-search", "00:03:00", rawBody={"search_term": "Older search"}),
    event("older-signal", "00:04:01", "search_no_results_found", search_term="Older search"),
    event("filter", "00:05:00", "shop_no_results_found", search="Kajal"),
    event("hidden", "00:06:00", search_term="Test", results_count=1, session="hidden"),
    event("desktop", "00:07:00", search_term="Desktop", results_count=0, session="desktop", device="Desktop"),
    event("anonymous-search", "00:08:00", search_term="Guest query", results_count=2, session=None),
]


def seed_search_events(con):
    init_raw(con)
    con.execute("INSERT INTO raw_users (id, name, email, phone_no) VALUES (?, ?, ?, ?)",
                [ACCOUNT, "Example Customer", "shopper@example.test", "5550102000"])
    extract._insert(con, "raw_event_log", extract._frame(EVENTS, RAW_SCHEMAS["raw_event_log"]), ignore=True)
    transform.run(con)
    con.execute("UPDATE sessions SET is_excluded = true WHERE session_id = 'hidden'")


class SearchesReport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.con = duckdb.connect()
        cls.addClassCleanup(cls.con.close)
        seed_search_events(cls.con)
    def get_rows(self, device_type=None, **params):
        token = core.DEVICE.set(core.parse_devices(device_type))
        try:
            with patch.object(core, "CON", self.con):
                report = searches(**params)
        finally:
            core.DEVICE.reset(token)
        self.assertTrue(report["ready"])
        return report["rows"]

    def test_admin_search_cases(self):
        rows = self.get_rows()
        self.assertEqual([(r["id"], r["term"], r["status"], r["results_count"], r["kind"]) for r in rows], [
            ("anonymous-search", "Guest query", "With results", 2, "Search"),
            ("desktop", "Desktop", "No results", 0, "Search"),
            ("filter", "Kajal", "No results", 0, "Shop filters"),
            ("older-signal", "Older search", "No results", 0, "Search"),
            ("old-search", "Older search", "Unknown", None, "Search"),
            ("legacy", "Legacy", "No results", 0, "Search"),
            ("purple", "Purple toner", "No results", 0, "Search"),
            ("first-purple", "Purple toner", "With results", 7, "Search"),
            ("browser-copy", "Serum", "With results", 5, "Search"),
        ])
        self.assertIsNone(rows[0]["session_id"])
        serum = rows[-1]
        self.assertEqual(serum["created_at"], datetime(2026, 9, 30, 18, 30, 1, tzinfo=timezone.utc))
        self.assertEqual([serum[field] for field in ("user_name", "phone", "email", "city", "ip", "page")],
                         ["Example Customer", "5550102000", "shopper@example.test", "Pune", "192.0.2.42", "/products"])

    def test_ist_event_dates_and_visit_filters(self):
        self.assertEqual(self.get_rows(date_to=date(2026, 9, 30)), [])
        self.assertEqual(self.get_rows(date_from=date(2026, 10, 1), date_to=date(2026, 10, 1)), self.get_rows())
        self.assertEqual([r["id"] for r in self.get_rows(device_type="Desktop web")], ["desktop"])
        self.assertIn("hidden", [r["id"] for r in self.get_rows(include_excluded=True)])
