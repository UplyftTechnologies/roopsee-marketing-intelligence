"""The bounce flag, through a real rebuild of made-up events in memory.

Run:  .venv\\Scripts\\python -m unittest tests.test_bounce -v
"""
import unittest

import duckdb

from mi import extract, transform
from mi.db import RAW_SCHEMAS, init_raw
from tests.test_searches import event


class Bounce(unittest.TestCase):
    def test_a_visit_that_did_nothing_is_a_bounce_not_a_blank(self):
        con = duckdb.connect()
        self.addCleanup(con.close)
        init_raw(con)
        events = [event("a", "00:00:00", "web_opened", session="left"),  # one page, nothing done
                  event("b", "00:00:00", "web_opened", session="clicked"), event("c", "00:00:05", "ui_clicked", session="clicked"),
                  event("d", "00:00:00", "web_opened", session="searched"), event("e", "00:00:05", search_term="Serum", session="searched")]
        extract._insert(con, "raw_event_log", extract._frame(events, RAW_SCHEMAS["raw_event_log"]), ignore=True)
        transform.run(con)
        got = dict(con.execute("SELECT session_id, is_bounce FROM sessions").fetchall())
        self.assertEqual(got, {"left": True, "clicked": False, "searched": False})


if __name__ == "__main__":
    unittest.main()
