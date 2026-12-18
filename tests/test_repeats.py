"""Repeated events (is_dup), through a real rebuild of made-up events in memory: the browser and backend copies of one action,
however far apart they arrive, and a page exit saved twice.

Run:  .venv\\Scripts\\python -m unittest tests.test_repeats -v
"""
import unittest

import duckdb

from mi import extract, transform
from mi.db import RAW_SCHEMAS, init_raw
from tests.test_searches import event


def rebuild(events):
    con = duckdb.connect()
    init_raw(con)
    extract._insert(con, "raw_event_log", extract._frame(events, RAW_SCHEMAS["raw_event_log"]), ignore=True)
    transform.run(con)
    return con


class Repeats(unittest.TestCase):
    def test_copies_of_one_action_count_once(self):
        con = rebuild([
            event("open", "00:00:00", "web_opened"),
            # the same click from the browser and, 6 seconds later, from the backend: one action
            event("browser", "00:00:10", "clicked_payment_method", analytics_event_id="evt-1", analytics_collector="browser"),
            event("backend", "00:00:16", "clicked_payment_method", analytics_event_id="evt-1", analytics_collector="visitor_api"),
            # a second click a minute later has its own id: a real second action
            event("again", "00:01:10", "clicked_payment_method", analytics_event_id="evt-2", analytics_collector="browser"),
            # a page exit: the browser beacon (no id) and the backend copy 4 seconds later; a later exit is real
            event("exit-beacon", "00:02:00", "left_site_products"),
            event("exit-backend", "00:02:04", "left_site_products", analytics_event_id="evt-3", analytics_collector="visitor_api"),
            event("back", "00:04:00", "page_scrolled"),
            event("exit-later", "00:05:00", "left_site_products"),
        ])
        self.addCleanup(con.close)
        got = dict(con.execute("SELECT id, is_dup FROM events_base").fetchall())
        self.assertEqual(got, {"open": False, "browser": False, "backend": True, "again": False,
                               "exit-beacon": False, "exit-backend": True, "back": False, "exit-later": False})


    def test_the_copy_that_knows_the_most_is_kept(self):
        con = rebuild([
            event("open", "00:00:00", "web_opened"),
            # a product page view: the browser copy first (no product, no score), the backend copy 0.3 s later with both
            event("pv-browser", "00:00:10", "page_viewed_product_detail", analytics_event_id="evt-9", analytics_collector="browser", seconds_on_page=1),
            event("pv-backend", "00:00:10.300", "page_viewed_product_detail", analytics_event_id="evt-9", analytics_collector="visitor_api",
                  productName="Vitamin A Lip mask", product_match_score=91),
        ])
        self.addCleanup(con.close)
        got = dict(con.execute("SELECT id, is_dup FROM events_base WHERE id LIKE 'pv-%'").fetchall())
        self.assertEqual(got, {"pv-browser": True, "pv-backend": False})

    def test_an_exit_right_after_the_same_exit_is_a_repeat_however_late(self):
        con = rebuild([
            event("open", "00:00:00", "web_opened"),
            event("exit-1", "00:01:00", "left_site_products"),
            event("exit-1-copy", "00:01:27", "left_site_products", analytics_event_id="evt-5", analytics_collector="visitor_api"),
            # back on the page and scrolled: the next exit is a real one
            event("scroll", "00:02:00", "page_scrolled"),
            event("exit-2", "00:03:00", "left_site_products"),
        ])
        self.addCleanup(con.close)
        got = dict(con.execute("SELECT id, is_dup FROM events_base WHERE id LIKE 'exit-%'").fetchall())
        self.assertEqual(got, {"exit-1": False, "exit-1-copy": True, "exit-2": False})

    def test_catch_all_click_beside_a_named_click_is_a_repeat(self):
        con = rebuild([
            event("open", "00:00:00", "web_opened"),
            # one tap on "Home": the catch-all tracker and the page's own event
            event("ui-home", "00:00:10", "ui_clicked", element="button", element_text="Home"),
            event("nav-home", "00:00:10.400", "clicked_nav_home"),
            # the named event can also arrive first
            event("cart", "00:00:30", "clicked_add_to_cart"),
            event("ui-cart", "00:00:31", "ui_clicked", element="button", element_text="Add to Cart"),
            # a click the page does not name itself stays (a page view right after does not hide it)
            event("ui-faq", "00:01:00", "ui_clicked", element="a", element_text="FAQs"),
            event("view", "00:01:00.500", "page_viewed"),
            # far from any named click: a real click
            event("ui-next", "00:02:00", "ui_clicked", element="button", element_text="Next"),
        ])
        self.addCleanup(con.close)
        got = dict(con.execute("SELECT id, is_dup FROM events_base WHERE event_name = 'ui_clicked'").fetchall())
        self.assertEqual(got, {"ui-home": True, "ui-cart": True, "ui-faq": False, "ui-next": False})


class ClickInWords(unittest.TestCase):
    def test_a_click_says_what_was_clicked_and_where_it_led(self):
        from mi.payload import click_text, slim
        self.assertEqual(click_text("ui_clicked", {"element": "button", "element_text": "Add to cart", "section": "Best sellers", "link_target": "/cart"}),
                         'Clicked "Add to cart" button in Best sellers → /cart')
        self.assertEqual(click_text("ui_clicked", {"element": "input_checkbox", "element_text": "COD", "checked": True}), 'Clicked "COD" checkbox (ticked)')
        self.assertEqual(click_text("ui_clicked", {"element": "a", "section": "dialog"}), "Clicked a link in a pop-up")
        self.assertIsNone(click_text("add_to_cart", {"element_text": "x"}))
        self.assertEqual(slim({"section": "footer", "user_agent": "x"}), {"section": "footer"})  # the section is kept when payloads are slimmed


if __name__ == "__main__":
    unittest.main()
