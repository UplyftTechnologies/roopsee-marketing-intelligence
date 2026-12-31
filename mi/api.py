"""FastAPI service: read-only analytics endpoints + editable exclusions + background refresh.

Run:  .venv/Scripts/python -m uvicorn mi.api:app --port 8000

The code is split by area; this file only wires the parts together and serves the dashboard:
  core        the app, database helpers and shared helpers      acquisition  campaigns, ad tagging health
  system      status, refresh jobs, data health                 people       profiles, users, cohorts, retention, audiences
  overview    overview, funnel, report table, insights          sessions     session list, filters, one session
  orders      orders, order analytics, basket lab               exclusions   rules to hide internal / test / bot traffic
  meta_ads    Meta Ads spend joined to sessions and orders      alerts       what changed this week, and the weekly summary
  inventory   stock held, batches and expiry, purchases and sales  (+ inventory_tables: the export-layout tables and their Excel file)
  ingredients ingredients, product page chips and picture checks (+ image_quality, image_text: also command line scripts)
  merchant    Google Merchant Center clicks, prices and product status (data: gmc)
  market      Merchant Center popular products and competitors (asked live)
  journeys    journey funnels (+ journey_detail: More detail)    presets      saved lists of user actions and the visits that match
  deeper      ads & landing-page cards, ad -> concern -> product segments     people labels shown on Audiences
The API process owns the DuckDB file (single writer). Reads are not blocked by a rebuild (it is one transaction).
"""
from . import acquisition, alerts, cache, chats, core, deeper, events, exclusions, geo, geo_products, ingredients, inventory, inventory_tables, journey_detail, journeys, logins, market, merchant, meta_ads, meta_map, orders, overview, pain, people, placements, presets, price_shoppers, prices, procure, products, realtime, roop_campaigns, searches, segments, sessions, sourcing, speed, system, updater
from .config import ROOT
from .core import app

# Everything stays reachable as `mi.api.<name>` (tests and scripts use it): copy each part's names into this module.
for _part in (core, system, overview, acquisition, people, sessions, events, geo, geo_products, pain, logins, chats, searches, deeper, journeys, journey_detail, placements, presets, segments, roop_campaigns, prices, price_shoppers, procure, products, inventory, inventory_tables, ingredients, sourcing, realtime, speed, orders, exclusions, meta_ads, meta_map, merchant, market, alerts, updater):
    globals().update({k: v for k, v in vars(_part).items() if not k.startswith("__")})

# ------------------------------------------------------------------ static dashboard (after `npm run build`); mounted last so it never shadows an /api route
from fastapi.staticfiles import StaticFiles  # noqa: E402

DIST = ROOT / "dashboard" / "dist"
if DIST.exists():
    app.mount("/", StaticFiles(directory=str(DIST), html=True), name="dashboard")
