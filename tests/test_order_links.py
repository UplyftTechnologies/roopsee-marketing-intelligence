"""The Orders list says which profile and visit each order opens.

Run:  .venv\\Scripts\\python -m unittest tests.test_order_links -v
"""
import unittest
from unittest.mock import patch

import duckdb

from mi import core, extract, transform
from mi.db import RAW_SCHEMAS, init_raw
from mi.orders import orders_list
from tests.test_searches import ACCOUNT, event


class OrderLinks(unittest.TestCase):
    def test_profile_and_session_of_each_order(self):
        con = duckdb.connect()
        self.addCleanup(con.close)
        init_raw(con)
        events = [{**event("a", "10:00:00", "web_opened", session="shop"), "user_id": ACCOUNT}]
        extract._insert(con, "raw_event_log", extract._frame(events, RAW_SCHEMAS["raw_event_log"]), ignore=True)
        bought = [{"id": "known", "user_id": ACCOUNT, "session_id": "shop", "total": 500, "state": "maharashtra", "city": "pune", "pincode": "411001", "status": "delivered", "created_at": "2026-10-01T10:05:00+05:30"},
                  {"id": "unknown", "session_id": "nowhere", "total": 400, "status": "delivered", "created_at": "2026-10-01T10:06:00+05:30"}]
        extract._insert(con, "raw_orders", extract._frame(bought, RAW_SCHEMAS["raw_orders"]), ignore=False)
        transform.run(con)
        with patch.object(core, "CON", con):
            rows = {r["order_id"]: r for r in orders_list(scope="all")["rows"]}
        self.assertEqual((rows["known"]["person_key"], rows["known"]["has_session"]), (ACCOUNT, True))
        with patch.object(core, "CON", con):
            self.assertEqual([r["order_id"] for r in orders_list(city="Pune", state="Maharashtra")["rows"]], ["known"])
            self.assertEqual([r["order_id"] for r in orders_list(pincode="411001")["rows"]], ["known"])
        self.assertEqual((rows["unknown"]["person_key"], rows["unknown"]["has_session"]), (None, False))


if __name__ == "__main__":
    unittest.main()
