"""Search activity and individual search results, using the local event cache."""

from datetime import date, timedelta
from math import isfinite
from urllib.parse import unquote

from .core import app, has_tables, q
from .payload import SEARCH_EVENTS
from .transform import j, jj


def _result_count(value: str | None) -> float | None:
    if value is None or value == "":
        return None
    try:
        count = float(value.strip() or "0")
    except ValueError:
        return None
    return count if isfinite(count) else None


def _search_rows(events: list[dict]) -> list[dict]:
    # The browser copy carries the search details. Keep the timestamp of the first copy.
    copies = {}
    unique = []
    for event in events:
        event_id = event["tracking_id"]
        key = (event["visitor_id"], event["session_id"], event["event_name"], event_id)
        if not event_id:
            unique.append(event)
        elif key not in copies:
            copies[key] = event
        elif event["collector"] == "browser" and copies[key]["collector"] != "browser":
            copies[key] = {**event, "created_at": copies[key]["created_at"], "city": event["city"] or copies[key]["city"]}
    unique.extend(copies.values())
    unique.sort(key=lambda e: (e["created_at"], e["event_name"] != "search_performed", e["id"]))

    rows = []
    last_search = {}
    for event in unique:
        kind = event["event_name"]
        term = event["search_term"] or event["legacy_term"]
        if not term and kind != "search_performed":
            term = event["shop_search"]
        term = (term or "").strip()
        visit = event["session_id"] or (None, event["visitor_id"] or event["id"])
        key = (visit, term.lower())
        if kind == "search_no_results_found":
            matching = last_search.get(key)
            if matching and event["created_at"] - matching["created_at"] <= timedelta(seconds=60):
                matching.update(status="No results", results_count=0)
                continue

        count = _result_count(event["raw_results"]) if kind == "search_performed" else 0
        row = {field: event[field] for field in (
            "id", "created_at", "session_id", "city", "region", "ip", "user_id", "user_name", "phone", "email", "source",
        )}
        row.update(term=term, kind="Shop filters" if kind == "shop_no_results_found" else "Search",
                   status="Unknown" if count is None else "No results" if count == 0 else "With results",
                   results_count=count, page=unquote(event["page"].rstrip("/") or "/") if event["page"] else "")
        rows.append(row)
        if kind == "search_performed":
            last_search[key] = row
    return sorted(rows, key=lambda row: row["created_at"], reverse=True)


@app.get("/api/searches")
def searches(date_from: date | None = None, date_to: date | None = None, include_excluded: bool = False):
    if not has_tables():
        return {"ready": False, "rows": []}

    # Filter by the event's IST date and the visit's device/exclusions. Read the event payload to
    # retain the original term and distinguish no-result searches from empty shop filters.
    events = q(f"""
        WITH selected AS (
            SELECT e.id, e.ts AS created_at, e.event_name, nullif(e.session_id, 'unknown') AS session_id, e.visitor_id,
                   coalesce(e.user_id, CASE WHEN e.session_id <> 'unknown' THEN s.user_id END) AS user_id,
                   nullif(nullif(e.user_name, ''), 'Guest') AS event_user_name,
                   CASE WHEN e.session_id = 'unknown' THEN e.city_n ELSE coalesce(s.city, e.city_n) END AS city,
                   CASE WHEN e.session_id = 'unknown' THEN e.region_n ELSE coalesce(s.region, e.region_n) END AS region,
                   CASE WHEN e.session_id = 'unknown' THEN e.ip ELSE coalesce(s.ip, e.ip) END AS ip,
                   CASE WHEN nullif(e.page_link, '') IS NOT NULL THEN e.path END AS page
            FROM events_base e JOIN sessions s ON e.session_id = s.session_id
            WHERE e.event_name = ANY(?) AND e.ts_ist::DATE BETWEEN ? AND ? AND (? OR NOT s.is_excluded)
        )
        SELECT a.* EXCLUDE (event_user_name), coalesce(a.event_user_name, nullif(u.name, '')) AS user_name,
               u.phone_no AS phone, u.email, {j('search_term')} AS search_term, {j('rawBody.search_term')} AS legacy_term,
               {j('search')} AS shop_search, {j('search_source')} AS source,
               coalesce({j('results_count')}, {j('rawBody.results_count')}) AS raw_results,
               {jj('analytics_event_id')} AS tracking_id, {jj('analytics_collector')} AS collector
        FROM selected a JOIN raw_event_log r ON r.id = a.id LEFT JOIN raw_users u ON lower(u.id) = a.user_id
        ORDER BY a.created_at, a.id
        """, [list(SEARCH_EVENTS), date_from or date.min, date_to or date.max, include_excluded])
    return {"ready": True, "rows": _search_rows(events)}
