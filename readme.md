# Roopsee Marketing Intelligence

Local analytics for the `event_log` tracking table (570k+ rows) plus orders, users and quiz data in production Supabase.

```
Supabase (production, READ-ONLY REST)
   └─ mi/extract.py    parallel day-window pulls, incremental, idempotent
        └─ data/mi.duckdb  raw_* tables
             └─ mi/transform.py  SQL: identity stitching → sessions → checkout / orders → users_360 → cohorts / campaigns
                  └─ mi/api.py   FastAPI (+ serves the built dashboard), split by area into the modules below
                       └─ dashboard/   React + Recharts
```

```
mi/core.py         the app, database helpers, shared helpers        mi/acquisition.py  campaigns, ad tagging health
mi/system.py       status, refresh jobs, data health                mi/people.py       profiles, users, cohorts, retention, audiences
mi/overview.py     overview, funnel, report table, insights         mi/sessions.py     session list, filters, one session
mi/realtime.py     today's sessions, live from Supabase (Real Time page)
mi/orders.py       orders, order analytics, basket lab              mi/exclusions.py   hide internal / test / bot traffic
mi/gmc.py          Google Merchant Center sync (read only)          mi/merchant.py     the Merchant Center page (and mi/market.py)
mi/meta_ads.py     Meta Ads joined to sessions and orders           mi/alerts.py       what changed this week, weekly summary
mi/payload.py      which event payload fields are kept              tests/             safety checks (see "Tests")
mi/inventory.py    stock, batches and the stock ledger (Inventory page)
```

## Quick start (macOS, Linux, Windows – terminal only)

**You need:** Python 3.11+, Node.js LTS (only once, to build the UI) and the `.env` file in this folder.
On a Mac: `brew install python node`.

```bash
cd roopsee-marketing-intelligence
python3 run.py            # on Windows: python run.py
```

That one command sets up whatever is missing, starts the dashboard and opens http://127.0.0.1:8000 in your browser.
Stop it with **Ctrl+C** in that terminal (or `python3 run.py --stop` from another one).

What it does for you – each step is skipped once done, so later starts take a few seconds:

1. checks the Python version and that `.env` has the production Supabase URL and key
2. creates `.venv` and installs the Python packages
3. builds the React dashboard (rebuilds only when the UI source changed)
4. **first run only:** downloads your event data from Supabase (read-only, about 4–5 minutes), then builds the analytics tables
5. starts the server and opens the browser. If it is already running, it just opens the page

`.env` is not in git, so on a new machine copy it into this folder yourself.

**Updating:** the **Update available** button at the top of the dashboard pulls the newest code from `main`, rebuilds and restarts, then reloads the
page. It needs a git clone with access to the repository, Node.js, and the dashboard started with `run.py`. It refuses when that computer has code
changes of its own, and keeps the old version if the update fails.

| Command | Does |
|---|---|
| `python3 run.py --refresh` | pull the newest events first, then start |
| `python3 run.py --no-browser` | don't open a browser tab |
| `python3 run.py --rebuild-ui` | force a rebuild of the dashboard UI |
| `python3 run.py --stop` | stop a running dashboard |
| `MI_PORT=8010 python3 run.py` | use another port (Windows PowerShell: `$env:MI_PORT=8010; python run.py`) |

Day to day you rarely need `--refresh`: the **Refresh data** button in the dashboard pulls only the new events
(about a minute) and rebuilds. **Nothing updates by itself**: the top bar shows "Data as of …" (amber after 6 hours, red after a day)
so you can see how old the data is, and the dashboard keeps working while a refresh runs.

If the Supabase key is missing from `.env`, the dashboard still starts with the data you already have; only Refresh needs the key.

### Manual / developer commands

Use `.venv/bin/python` on macOS/Linux or `.venv\Scripts\python` on Windows:

```bash
.venv/bin/python -m mi.cli serve        # server only (UI must already be built)
.venv/bin/python -m mi.cli all          # extract + transform from the command line
cd dashboard && npm run dev             # hot-reload UI on http://localhost:5173 (proxies /api to :8000)
cd dashboard && npm start               # the same development UI, started through Nodemon
```

`python -m mi.cli {extract | transform | all | serve | access | slim | compact | purge}`:

| Command | Does |
|---|---|
| `access` | says which Supabase key is in use and what it can do (never prints the key) |
| `slim` | one-off: removes duplicated fields and tracking plumbing from stored event payloads, then shrinks the file (a 967 MB file became 390 MB). Everything can be restored by a normal pull |
| `compact` | shrinks the file after deleting data |
| `purge 365 [--yes]` | retention: deletes raw events older than N days (dry run unless `--yes`) |

DuckDB allows one writer, so stop the dashboard
before using `extract` / `transform` from the command line (or just use the buttons in the dashboard).

### Troubleshooting

| Message | Fix |
|---|---|
| `command not found: python` (macOS) | use `python3` – macOS has no plain `python` |
| "Python 3.11 or newer is required" | macOS: `brew install python`; otherwise https://www.python.org/downloads/ (the macOS built-in python3 is usually too old) |
| "Node.js is required once" | macOS: `brew install node`; otherwise https://nodejs.org/ (LTS), then run again |
| "no Supabase key found" / "PRODUCT_SUPABASE_URL is missing" | add the production URL and a key to `.env`: `PRODUCT_SUPABASE_READ_KEY` (read-only, best: `docs/read-only-access.md`) or `PRODUCT_SUPABASE_SERVICE_KEY`. The dashboard still opens without it; only Refresh needs it |
| "Port 8000 is used by another program" | close that program, or start with `MI_PORT=8010` |
| Page shows "No analytics tables yet" | press **Refresh data**, or run `python3 run.py --refresh` |

## Optional: Meta Ads

Add these to `.env` (never commit it) and press **Refresh**; the **Meta Ads** page then shows spend, clicks, CTR, CPC and what your own tracking says the spend brought in.

```
META_ACCESS_TOKEN=<token with the ads_read permission>
META_AD_ACCOUNT_IDS=act_1234567890,act_9876543210   # optional; default = every account the token can list that has spent money
META_SINCE=2026-06-01                               # optional first day to pull
```

- **Read-only.** The client only sends GET requests, the token travels in a header and is redacted from every error message and API response.
- A normal user token expires after about 60 days. Create a **System User** token in Business Settings (it does not expire) for production use.
- An ad account can be readable without appearing in the token's account list (for example a boosted-Instagram-post account). If a campaign id in your UTM tags is not matched, look it up in the Graph API and add its account to `META_AD_ACCOUNT_IDS`.
- Campaign matching uses the id in `utm_campaign` (or the ad-set / ad id). Put this in each ad's URL parameters so every click carries real ids: `utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_content={{ad.id}}&utm_term={{adset.id}}`

## Meta ad placements

**Meta Ads → Ad placements** shows where on Facebook and Instagram your ads were shown (Reels, Feed, Stories …) and what those visitors did, with
filters for placement, app, audience, image or video, campaign, ad set and ad. It reads the parameters on your ad links (`placement={{placement}}`,
`audience=`, `media_type=`) from the event data; no Meta token is needed. The rebuild (`mi/placement_sql.py`) makes the `session_ads` table.

## Meta ad performance map

**Meta Ads → Performance map** draws every ad that spent in the dates as its picture, by spend (across) and a measure you choose (up): web visits, quiz, funnel, clicks,
engagement, rates and costs (`dashboard/src/pages/map/metrics.js`), filters by campaign, ad set, ad type and active ads, and a daily chart for the ad you click. It needs the Meta sync (`META_ACCESS_TOKEN`);
ad types come from the creative (`mi/meta_map.py`). Both axes have a Log / Linear switch (`dashboard/src/pages/map/layout.js`).

## Inventory (Catalog & pricing → Inventory)

Stock on hand, every batch with its expiry, and the ledger of purchases, sales and write-offs. The refresh copies Supabase's `store_inventory`, `inventory_batches` and
`inventory_movements` (read only; the page is as fresh as the last Refresh) and joins them to the catalog by `master_products.id` (kept as `raw_catalog_master.master_id`,
so one Refresh after upgrading is needed for product names). The page, `mi/inventory.py`, has the tabs Stock, Batches & expiry and Movements (with CSV export), then the export-layout tabs below.
The limits (low stock: 2 units or under 7 days of cover; expiring: 90 days; sales window: 30 days) are `INVENTORY_RULES` at the top of `mi/inventory.py`.
Write-offs are ledger rows of type `sale` with source `writeoff`: shown on their own, never counted as sales. How each number is worked out is on the Data dictionary page.

**More tables, in the layout of the production exports** (`mi/inventory_tables.py`; the same columns as the files in `prod_exports`, read from the Refresh like the rest):
**Purchases** and **Sales & write-offs** (the movements joined to the product sheet and to a batch: the product's one batch whose expiry date, procured date and barcode equal the
ones the movement carries, blank when none or several fit), **Unit movements** (every movement split into one row per unit, whatever its quantity, with the stock before and after
that unit) and **Product sheet** (all 25 columns of `master_products`, including the hand-typed Nykaa / Tira / Broadway prices, which no page uses for pricing). Each tab, and the
three above, has **Download Excel**, and **Download all tables (Excel)** gives one workbook with a sheet per table. The Excel files are built on the server (`openpyxl`),
hold every row (the screen is cut at 20,000) and ignore the filters on screen. A Refresh is needed once to pull the extra product-sheet columns and `website_order_batch_takes`. `tests/test_inventory_tables.py` checks them.

**Sourcing sheet (Source MRP, Sourcing price pp, Brand Sourcing)** (`mi/sourcing.py`): **Import sourcing sheet** (Inventory page) fills the two prices from a `.csv` or `.xlsx` sheet by its `Product UID`
(the product sheet's `Product-id`). A code that is not there but is there without its last number (`…/34/01/07` -> `…/34/01`) goes to that product. Codes that still match nothing are listed
for you to map to a product or skip (remembered for the next sheet, a suggestion is only shown); a product on several rows with different values is not filled until you pick a row.
Nothing is saved before **Save**, and **Undo last import** puts the values back. They are kept in the local `product_sourcing` table (a rebuild never drops it, nothing goes to Supabase).
Brand Sourcing is read from the same sheet like the other two columns (a sheet may carry any of the three; a blank cell never wipes a saved value). A sheet with no Product UID but a Brand column and a
Brand Sourcing column is keyed by brand: the value goes to every product of that brand. The **Sourcing columns** switch shows them in Stock, Purchases, Sales & write-offs, Unit movements and Product sheet, and in their Excel files. `tests/test_sourcing.py` checks it.

## Ingredient Intelligence (Catalog & pricing → Ingredient Intelligence)

Every ingredient and product in one place, built from the product sheet (the last **Refresh**) and the PDP catalog workbook. The **Skincare / Makeup / Hair** switch above the tabs
shows one section at a time (worked out from the category and type: `section()` in `mi/ingredients.py`). Product view also lists the text read from each of the product's pictures.

| Tab | What it shows |
|---|---|
| Explorer | each ingredient with its products, brands, views, carts and units sold; filter by role, category, brand, skin type, concern, or "products containing / without" |
| Matrix | ingredient against category, type, brand, concern or skin type |
| Product view | the chips the product page shows, with the same text a shopper reads on tapping them, and every ingredient |
| Gaps & conflicts | missing lists or chips, hero ingredients absent from the full list, fragrance-free claims that list fragrance, likely duplicate names to merge |
| Images & text | flagged pictures (broken, low resolution, blurry, odd shape, tiny product, over-compressed, duplicate) and search over the text read from them |

Chips are imported from `roopsee/skinmeta/Roopsee_PDP_Catalog_Enriched checked.xlsx` when that folder is there; otherwise, or after the workbook changes, use
**Import PDP workbook** on Product view. `mi/chips.py` copies the website's chip text rules; `tests/test_ingredients.py` compares the two.

The picture checks need extra libraries that the dashboard itself does not (there is no `onnxruntime` for some computers, for example Intel Macs on Python 3.14).
Install them once on the computer that runs the checks:

```bash
.venv/bin/python -m pip install -r requirements-ocr.txt
```

They run from the buttons on Images & text, or from a terminal (they can be stopped and run again; only new pictures are done):

```bash
.venv/bin/python -m mi.image_quality      # measure every product picture   (--limit N, --redo)
.venv/bin/python -m mi.image_text         # read the text in every picture  (RapidOCR, on this computer)
```

Results are in `data/images.sqlite`, copies of the pictures in `data/product_images/`. The limits for "low quality" are at the top of `mi/image_quality.py`.
Nothing is written to Supabase.

## Merchant Center (Catalog & pricing → Merchant Center)

Traffic from Google (ads or free listings, compared with the period before), competitors, popular products, your prices against Google's benchmark, and product status. Read only. It needs a Google Cloud service account added to your Merchant Center account and `GMC_ACCOUNT_ID` in `.env`: see [docs/google-merchant.md](docs/google-merchant.md).

## Real Time (Overview → Real Time)

Today's visits as they happen, grouped by session, or one earlier day chosen with the date box at the top. Unlike every other page it does **not** read the
local copy: `mi/realtime.py` asks Supabase `event_log` directly (the same read-only, GET-only client), keeps today's events in memory and, every 10 seconds,
pulls only the new ones. The first load of the day takes about 15 seconds; later updates about 1 second. An earlier day takes 10-30 seconds the first time and
is then kept in memory (the last 6 days asked for). The day is the IST calendar day, the date picker of the other pages does not apply, and internal / test /
bot traffic is hidden by default (tick **Include internal / test** to see it; it shows how many are hidden, and an *internal* badge in the table and the pop-up says why each one is flagged). A session is **live** when its last event is under 5 minutes old. Repeats of the same action
within 2 seconds count once. The **Prices** column lists the catalogue products a visit viewed, added, wishlisted or ordered, with **Compare prices** (the same pop-up as on Sessions, at the moment of the event); the CSV has them in *Products compared*. The **Clarity** icon (in the table and in a session's pop-up) opens that visit's recording in Microsoft Clarity; a
visit that is live or has only just ended may not have one there yet. The pop-up also lists the session, visitor and user ids, the IP address and the location. **Who** shows a logged-in visitor's account name, or their phone number (then email) when the account has no name.
The exclusion list is the one the other pages use, read from the local copy on every update. Every rule kind applies here (name, ip, session / user / visitor id, phone,
email or @domain, host, country, region, city, device, browser, source, campaign, channel, any text, and the built-in staff_roles, admin_pages, dev_hosts, non_india and
crawler_ua), with accounts (role, email, phone, name) looked up from the local copy, then Supabase. A rule that names a person hides that visitor's and that
account's other sessions of the day, and whoever the other pages already hide (`excluded_visitors` / `excluded_users`, which hold what was found on earlier days) stays hidden;
those two lists change only on Refresh or when exclusions are edited. If the exclusion list cannot be read (the local copy is missing or busy) the built-in default
rules stand in and a banner says so; if accounts cannot be looked up, a banner warns that staff / email / phone rules may miss some sessions. What is still different
from the other pages: a visitor is linked to an account only by the events on the day itself, not by the stitched identity map, so a past day can differ by a few
sessions from the Sessions page until its next Refresh.

**Sessions over time** counts the sessions started per hour or per minute from 12 am; drag the handles under the per-minute graph to zoom. **Bar / Line** switches how it is drawn. **Compare with** draws
up to 3 other dates over the day on screen, with each date's total and, when today is among them, its total by the current time. The session filters, the
chips and the search box apply to every date.

## Blog, revisit and out-of-stock filters

**Sessions** and **Users** have switches for: read a blog, finished a blog, saw an out-of-stock product, returning visitor, came back after
delivery, tracked an order, opened a tracking link. The definitions are at the top of `mi/visit_flags.py` and on the Data dictionary page.
"Came back after delivery" counts only orders that have a delivery time recorded.

**Sessions → Out of stock viewed** (quick view) has two sides: **Products** (times viewed, visits, people, repeat viewers, reachable by phone,
bought later, stock now: out of stock or restocked, with a switch for only what is still out) and **Visits**. Click a product to see its visits. Both follow the dates and filters on screen.

The rebuild makes the `session_flags` and `stock_views` tables; a data file built by an earlier version gets them when the dashboard starts.

## From a pain point to the visits

Every number on **Pain points** (problems, tiles, spikes, payment failures, pincodes, out-of-stock products, slow pages, daily bars) opens **Sessions** with exactly those
visits, a "What went wrong" column and a way back. The rules are in `mi/pain_filter.py`; `tests/test_invariants.py` checks the clicked number against the list.

## Price intelligence (competitor prices)

The **Price intelligence** tab compares every product in the product sheet (`master_products`) with its live **regular** price on
**Nykaa, Tira, Purplle and Myntra**: where we cost more or less, by brand and category, revenue at risk, price-sensitive products, competitors
out of stock, price changes and history. **Refresh all prices** (on the tab) reads the latest prices; from a terminal:
`.venv/Scripts/python -m mi.cli prices [nykaa|tira|purplle|myntra]` (stop the dashboard first, DuckDB has one writer).

- **Price vs shoppers** (tab): prices with views, add to carts, checkout and orders by day (separate graphs by default, or one combined chart; products and visit lists can be searched), who left checkout and at what price,
  who saw a higher price than today's (win-back), and cart rate by price gap. Checkout events carry no product list, so carts are worked
  out from the adds: the rules are at the top of `mi/price_shoppers.py`, checked by `tests/test_price_shoppers.py`.
- **Lowest ever / Lowest on** (comparison columns): the lowest price ever recorded among us and the matched shop pages, and who asked it.
- **From a session:** product view, add to cart, wishlist and order events have **Compare prices**, a read-only pop-up with the prices
  at that moment and now. The Sessions list, **Events → Event rows** and **Real Time** (table and session pop-up) have the same button in their **Prices** column. Real Time matches today's events as they arrive (`mi/realtime.py`, the same matcher in `mi/price_shoppers.py`), so it needs the product catalogue and price history from the local copy, and shows no button until those exist. An order placed in the last few minutes has no button until the next Refresh: the site's `order_placed` event carries the totals but not the items, which come from the order lines.
- **One product:** the refresh button in a row of the comparison (or in the product's history pop-up) reads only that product and shows
  the result for each shop. It searches again where there is no confirmed match, uses the stored site product lists however old, and does not
  wait after a refusal. It takes the same lock as a full refresh, so only one runs at a time, and it never counts as the last full refresh.
- **Screen:** the comparison marks the cheapest shop price and flags doubtful ones (**Check match**); on phones it lists product cards.
  The code is in `dashboard/src/pages/Prices.jsx` and `dashboard/src/pages/prices/`.
- **What is read:** only public product pages and the sitemaps each site lists in its robots.txt (no search pages, no logins), one page at a
  time per site with a 3-4 s pause. A full refresh takes about 15-20 minutes; the first one also loads each site's product list (refreshed weekly).
- **Matching:** the link in the sheet when it points at the site (nykaaman.com links are read on nykaa.com); else brand + name + size from the
  site's product list. Purplle pages carry the barcode, so a Purplle match is automatic only when it equals `bar_code` in the sheet.
  Myntra: its sitemap lists ~8 million mostly-fashion pages, so only the pages of our brands are stored (`price_index_keys` says which brands;
  the list is read again when a brand is added, else weekly). A Myntra page lists every size with its own price: the one of our size is used.
  Reading the whole Myntra list takes about 15-20 minutes. Anything uncertain waits in **Review matches** (confirm, reject or paste the link); decisions are kept.
- **Our price** is the sheet's Selling Price / MRP. The hand-typed `Nykaa Price` / `Tira Price` / `Broadway Price` columns are not used.
- **Storage**: prices are stored in `data/mi.duckdb` (`price_matches`, `price_snapshots`, `price_own`, `price_runs`, `price_index`),
  which a data rebuild never drops. Optionally they are **shared between computers** through Supabase: see [docs/price-sync.md](docs/price-sync.md).
  That is the only thing the dashboard ever writes to Supabase, it is off unless `PRICES_SUPABASE_KEY` is set, and the key only reaches the `mi_price_*` tables.
- Pages are fetched with [Scrapling](https://github.com/D4Vinci/Scrapling) (`pip install -r requirements.txt`; no browser download is needed).
  When a site changes its pages, its pages fail with "layout not recognised" in the Refresh log: the readers are in `mi/price_sites.py`,
  and `tests/test_prices.py` checks them on saved pages (`tests/fixtures/prices`).

## Procurement (where to buy)

The **Procurement** tab lists, for every product in the product sheet, its price on **Maccaron, The Face Shop, Beauty Matters and Kindlife**,
the cheapest in-stock source and the saving against our selling price. Kindlife is read from its brand pages, the others from their product lists or pages. **Refresh all prices** takes about 15-30 minutes; each row also has its own
**Refresh**. A match is trusted when the barcodes agree, or brand, name and size all fit; others are marked **check** and are never picked as the
best price. The **Review matches** tab (or **Matches** on a row) confirms, rejects or replaces a link, and those choices are kept.
Prices and choices are stored in `data/procurement.json`, separate from Price intelligence. They can be **shared between computers**: see
[docs/procurement-sync.md](docs/procurement-sync.md).
Listed retail prices only: no shipping, coupons or bulk rates. The readers are in `mi/procure.py`, checked by `tests/test_procure.py`.

## Sharing exclusions

**Exclusions → Share your exclusion list** downloads your rules as JSON or CSV; a teammate opens **Import a list…** on their dashboard and only the missing rules are added. The file contains staff phone numbers, emails and IPs: send it privately.

## Safety

- Only `PRODUCT_SUPABASE_URL` / `PRODUCT_SUPABASE_SERVICE_KEY` are read from `.env`. The client in `mi/supa.py` exposes
  **GET only** – nothing is ever written to production.
- `.env` and `data/` are git-ignored. `data/mi.duckdb` contains customer phone numbers and emails – keep it local.

## Exclusions (edit from the **Exclusions** tab)

Excluded traffic is flagged (`is_excluded`, `excl_reason`), never deleted. Add / edit / disable / delete rules for:
name, IP (supports `45.119.*`), session id, user id, browser (visitor) id, phone, email or `@domain`, host, country,
state, city, device, browser, source, campaign, channel, or any free text. Identity-type rules (user, browser, phone,
email, name) remove every session of that person. Every change re-applies automatically (~15 s).

Built-in rules (all editable): `staff_roles`, `admin_pages`, `dev_hosts`, `non_india`, `staff_orders`,
`@roopsee.com`, `@joinuplyft.com`, `qa_bot`.

## Tests

```
.venv\Scripts\python -m unittest discover -s tests -v     (macOS/Linux: .venv/bin/python)
```

27 checks for things that must always hold: "did" + "did not" adds up to every session, the same order count on every screen,
pages of a list never repeat a row, every endpoint answers, trimming never drops a field the pipeline reads. They read a copy of
the data, so they are safe to run while the dashboard is open (if the file is locked, point `MI_DB_PATH` at a copy).

`tests/snapshot.py` saves every endpoint's answer to a folder so two versions of the code can be compared (`--diff before after`).

## Keeping the key safe

The pipeline only reads, but a service-role key can do anything. Use a read-only key instead: `docs/read-only-access.md`
(10 minutes, once) and check with `python -m mi.cli access`.

## Definitions worth knowing

Every number is explained in the dashboard: **Admin → Data dictionary**. The short version:


- **Session** = `session_id`. **Person** = logged-in account, or an anonymous browser (`visitor_id`); a browser is linked to an
  account from any event or `visitor_identity_links` row that carries both.
- **Channel** is derived per session: UTM params → gclid/fbclid → referrer → direct.
- **Order credited twice, on purpose**: to the session it happened in, and to the buyer's *first* visit (first touch).
- **Valid order** = status not `payment_cancelled` / `payment_pending`, and not a ₹1 test order. Each sale also has a payment state
  (confirmed / COD pending / unconfirmed / conflicting); unconfirmed ones are flagged "at risk" but still counted.
- **Repeated events**: the tracker often fires one action several times; repeats within 2 seconds are flagged (`is_dup`) and left out of counts, never deleted.
- **Time spent** counts only gaps of 30 minutes or less between events (a session id can live for weeks).
- **A rebuild never freezes the dashboard**: it runs as one transaction and readers keep seeing the previous tables until it commits.
  Results are deterministic: rebuilding the same data twice gives identical numbers.
- Event names changed across three tracking generations; `event_key()` in `mi/transform.py` maps them to one set
  (the **Data & ETL** tab lists every event name and what it maps to).

## Not built yet

Automated personalised message sending (MSG91 / WhatsApp). `users_360.segment` and the abandoned-checkout list are the inputs for it.
