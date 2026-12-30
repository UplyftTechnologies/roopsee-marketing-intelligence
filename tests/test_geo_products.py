"""Map: product views and searches by place (mi/geo_products.py)."""

import unittest
from unittest.mock import patch

import duckdb
from fastapi import HTTPException

from mi import core, extract, transform
from mi.db import RAW_SCHEMAS, init_raw
from mi.geo_products import geo_products


def ev(id, ts, name, session, city=None, region=None, **extra):
    return {"id": id, "created_at": f"2026-10-01T{ts}+05:30", "event_name": name, "session_id": session, "visitor_id": f"browser-{session}",
            "device": "Mobile", "city": city, "region": region, "country": "IN" if city else None,
            "page_link": "https://roopsee.com/products/x", "extra_data": extra}


def view(id, ts, session, product, **place):
    return ev(id, ts, "product_viewed", session, productName=product, **place)


def search(id, ts, session, term, results, **place):
    return ev(id, ts, "search_performed", session, search_term=term, results_count=results, **place)


EVENTS = [
    # Pune (Maharashtra): two visits, Serum x3 (one of them again after the 2-second repeat window), Toner x1
    view("p1", "10:00:00", "pune1", "Vitamin C Serum", city="Pune", region="Maharashtra"),
    view("p2", "10:00:30", "pune1", "Vitamin C Serum"),
    view("p3", "10:01:00", "pune1", "Toner"),
    view("p4", "10:00:00", "pune2", "vitamin c serum", city="Pune", region="Maharashtra"),
    # an exact repeat of the same view within 2 seconds is one view
    view("p5", "10:00:01", "pune2", "vitamin c serum"),
    # Bengaluru (Karnataka)
    view("b1", "11:00:00", "blr", "Toner", city="Bengaluru", region="Karnataka"),
    # a visit nobody could place
    view("n1", "12:00:00", "nowhere", "Toner"),
    # hidden (excluded) visit in Pune
    view("h1", "13:00:00", "hidden", "Secret", city="Pune", region="Maharashtra"),
    # searches
    search("s1", "14:00:00", "pune1", "Serum", 5),
    search("s2", "14:01:00", "pune2", "serum", 0),
    search("s3", "14:02:00", "blr", "Kajal", 0),
    search("s4", "14:03:00", "nowhere", "Serum", 3),
]


class GeoProducts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.con = duckdb.connect()
        cls.addClassCleanup(cls.con.close)
        init_raw(cls.con)
        extract._insert(cls.con, "raw_event_log", extract._frame(EVENTS, RAW_SCHEMAS["raw_event_log"]), ignore=True)
        transform.run(cls.con)
        cls.con.execute("UPDATE sessions SET is_excluded = true WHERE session_id = 'hidden'")

    def get(self, **params):
        with patch.object(core, "CON", self.con):
            return geo_products(**params)

    def by_name(self, report):
        return {a["name"]: a for a in report["areas"]}

    def test_views_by_state_add_up_with_what_could_not_be_placed(self):
        r = self.get(kind="views", level="state")
        areas = self.by_name(r)
        self.assertEqual({n: a["count"] for n, a in areas.items()}, {"Maharashtra": 4, "Karnataka": 1})
        self.assertEqual(areas["Maharashtra"]["visits"], 2)
        self.assertEqual(r["unplaced"]["count"], 1)
        self.assertEqual(r["totals"]["count"], 6)
        self.assertEqual(sum(a["count"] for a in r["areas"]) + r["unplaced"]["count"], r["totals"]["count"])

    def test_product_names_are_counted_however_they_were_cased(self):
        top = self.by_name(self.get(kind="views", level="state"))["Maharashtra"]["top"]
        self.assertEqual([(t["name"], t["count"]) for t in top], [("Vitamin C Serum", 3), ("Toner", 1)])

    def test_views_by_city_and_one_product(self):
        r = self.get(kind="views", level="city", item="TONER")
        self.assertEqual({a["name"]: a["count"] for a in r["areas"]}, {"Pune, Maharashtra": 1, "Bengaluru, Karnataka": 1})
        self.assertEqual(r["unplaced"]["count"], 1)
        for a in r["areas"]:
            self.assertTrue(6 < a["lat"] < 38 and 67 < a["lon"] < 98.5)

    def test_hidden_visits_only_when_asked(self):
        self.assertNotIn("Secret", [i["name"] for i in self.get(kind="views")["items"]])
        shown = self.get(kind="views", include_excluded=True)
        self.assertIn("Secret", [i["name"] for i in shown["items"]])
        self.assertEqual(shown["totals"]["count"], 7)

    def test_searches_by_state_and_no_result_filter(self):
        r = self.get(kind="searches", level="state")
        areas = self.by_name(r)
        self.assertEqual(areas["Maharashtra"]["count"], 2)
        self.assertEqual(areas["Maharashtra"]["no_results"], 1)
        self.assertEqual(areas["Maharashtra"]["top"], [{"name": "Serum", "count": 2}])
        self.assertEqual(r["totals"]["count"], 4)
        zero = self.get(kind="searches", level="state", no_results=True)
        self.assertEqual({n: a["count"] for n, a in self.by_name(zero).items()}, {"Maharashtra": 1, "Karnataka": 1})
        self.assertEqual(zero["totals"]["count"], 2)
        self.assertEqual([i["name"] for i in zero["items"]], ["Kajal", "serum"])

    def test_pincode_level_only_places_visits_that_gave_one(self):
        r = self.get(kind="views", level="pincode")
        self.assertEqual(r["areas"], [])
        self.assertEqual(r["unplaced"]["count"], r["totals"]["count"])

    def test_bad_arguments(self):
        for bad in ({"kind": "orders"}, {"level": "street"}):
            with self.assertRaises(HTTPException):
                self.get(**bad)


if __name__ == "__main__":
    unittest.main()
