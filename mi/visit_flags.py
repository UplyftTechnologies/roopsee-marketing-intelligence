"""What a visit did that the pipeline's own f_ columns do not say: read a blog, came back, tracked an order, met an out-of-stock product.

Three tables, made by the rebuild from events_base, sessions and orders_clean:

  session_flags  one row per visit: the Did / Did not switches of the Sessions and Users filters
  stock_views    one row per time a visit met an out-of-stock product (the Out of stock viewed quick view)
  user_returns   one row per person who came back: how long the first return took (Came back after, on Users)

"Came back" is judged on visit starts, not on session ids: a session id can live for weeks, so a new start is the first event of a session,
or the first one after more than 30 idle minutes (the same idle limit "time spent" uses). Someone still on the site when midnight passes, or
when their order is delivered, has therefore not come back.
"""
from .transform import jj

IDLE = "INTERVAL 30 MINUTE"
TRACKING_EVENTS = ("viewed_order_tracking", "viewed_track_orders_list", "viewed_order_history", "page_view_order_history", "refreshed_order_tracking",
                   "clicked_track_order_card", "clicked_track_on_courier")
STOCK_EVENTS = ("out_of_stock_viewed", "out_of_stock_add_attempt")
TABLES = ("session_flags", "stock_views", "user_returns")
# how long the first return took: (value, label, hours it stays below); each starts where the one before ends
RETURN_BUCKETS = (("under_6h", "Under 6 hours", 6), ("6h_to_24h", "6 to 24 hours", 24), ("1d_to_3d", "1 to 3 days", 72),
                  ("3d_to_7d", "3 to 7 days", 168), ("over_7d", "More than 7 days", None))
FLAGS = ("f_blog", "f_blog_done", "f_returning", "f_after_delivery", "f_tracking", "f_tracking_link", "f_oos")


def _list(values) -> str:
    return ", ".join(f"'{v}'" for v in values)


def visit_flags_sql() -> str:
    bucket = " ".join(f"WHEN hours < {upto} THEN '{key}'" for key, _, upto in RETURN_BUCKETS if upto)
    last = RETURN_BUCKETS[-1][0]
    return f"""
CREATE OR REPLACE TABLE stock_views AS
SELECT * FROM (
  SELECT e.session_id, e.ts, e.event_name,
    -- the site sends product_name; events_base.product_name only reads the older productName
    coalesce({jj('product_name')}, {jj('alt_product_name')}, nullif(e.product_name, ''), {jj('alt_product_id')}) AS name,
    nullif(e.brand, '') AS brand, coalesce({jj('product_id')}, {jj('alt_product_id')}) AS product_id
  FROM events_base e JOIN raw_event_log r ON r.id = e.id WHERE NOT e.is_dup AND e.event_name IN ({_list(STOCK_EVENTS)}))
WHERE name IS NOT NULL AND name <> 'Product';  -- 'Product' is the tracker's placeholder

CREATE OR REPLACE TABLE session_flags AS
WITH ev AS (
  SELECT session_id, ts, ts_ist::DATE AS d, path, lag(ts) OVER (PARTITION BY session_id ORDER BY ts, id) AS prev
  FROM events_base WHERE NOT is_dup),
starts AS (
  SELECT ev.session_id, coalesce(s.user_id, s.visitor_key) AS person_key, ev.ts, ev.d, ev.path
  FROM ev JOIN sessions s ON s.session_id = ev.session_id
  WHERE ev.prev IS NULL OR ev.ts - ev.prev > {IDLE}),
first_day AS (SELECT person_key, min(d) AS d FROM starts GROUP BY 1),
delivered AS (  -- each buyer's first delivery; only orders with a recorded delivery time
  SELECT coalesce(o.user_id, s.user_id, s.visitor_key) AS person_key, min(o.delivered_at) AS at
  FROM orders_clean o LEFT JOIN sessions s ON s.session_id = o.session_id
  WHERE o.is_valid AND o.delivered_at IS NOT NULL GROUP BY 1),
came AS (
  SELECT st.session_id, bool_or(st.d > f.d) AS f_returning, bool_or(st.ts > dv.at) AS f_after_delivery,
    bool_or(st.path LIKE '/tracking/_%') AS f_tracking_link
  FROM starts st JOIN first_day f ON f.person_key = st.person_key LEFT JOIN delivered dv ON dv.person_key = st.person_key
  GROUP BY 1),
did AS (
  SELECT session_id,
    bool_or(event_name = 'blog_article_viewed' OR path LIKE '/blog/_%') AS f_blog,
    bool_or(event_name = 'blog_article_finished') AS f_blog_done,
    bool_or(event_name IN ({_list(TRACKING_EVENTS)}) OR path LIKE '/tracking%' OR path LIKE '/order-history%') AS f_tracking
  FROM events_base WHERE NOT is_dup GROUP BY 1)
SELECT s.session_id,
  coalesce(did.f_blog, false) AS f_blog, coalesce(did.f_blog_done, false) AS f_blog_done,
  coalesce(came.f_returning, false) AS f_returning, coalesce(came.f_after_delivery, false) AS f_after_delivery,
  coalesce(did.f_tracking, false) AS f_tracking, coalesce(came.f_tracking_link, false) AS f_tracking_link,
  s.session_id IN (SELECT session_id FROM stock_views) AS f_oos
FROM sessions s LEFT JOIN did ON did.session_id = s.session_id LEFT JOIN came ON came.session_id = s.session_id;

-- a person's first return: the first idle gap over 30 minutes in all their events, whichever session ids they fall in
CREATE OR REPLACE TABLE user_returns AS
WITH ev AS (
  SELECT coalesce(s.user_id, s.visitor_key) AS person_key, e.ts,
    lag(e.ts) OVER (PARTITION BY coalesce(s.user_id, s.visitor_key) ORDER BY e.ts, e.id) AS prev
  FROM events_base e JOIN sessions s ON s.session_id = e.session_id WHERE NOT e.is_dup),
first_return AS (
  SELECT person_key, min_by(epoch(ts) - epoch(prev), ts) / 3600.0 AS hours
  FROM ev WHERE person_key IS NOT NULL AND ts - prev > {IDLE} GROUP BY 1)
SELECT person_key, CASE {bucket} ELSE '{last}' END AS bucket FROM first_return;
"""


def ensure(con) -> None:
    """Make these tables when the data on this computer was built before they existed, so an update needs no Refresh."""
    have = {r[0] for r in con.execute("SELECT table_name FROM information_schema.tables").fetchall()}
    if {"events_base", "sessions", "orders_clean", "raw_event_log"} <= have and not set(TABLES) <= have:
        con.execute(f"BEGIN TRANSACTION; {visit_flags_sql()} COMMIT;")
