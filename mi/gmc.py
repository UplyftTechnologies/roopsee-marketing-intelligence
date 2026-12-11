"""Google Merchant Center: read-only Merchant API client and sync into DuckDB.

* Reads three reports: product_performance_view (clicks and impressions per day, product, customer country and traffic type),
  product_view (status and stock of each product) and price_competitiveness_product_view (Google's price benchmark).
  The last two have no history: each sync replaces them with what Google says now.
* Signs in as a Google Cloud service account whose key file stays on this computer. The only thing ever written to Google is the
  one-time registration of the Cloud project, and only when someone runs `python -m mi.cli gmc register`.
* .env:  GMC_ACCOUNT_ID=1234567890     optional: GMC_SERVICE_ACCOUNT_FILE=data/gmc-service-account.json   GMC_SINCE=2026-06-01
* The first sync reads the last 180 days; later ones re-read the last 7 days (Google restates recent numbers) and add what is new.
* Set-up steps: docs/google-merchant.md
"""
import json
import re
import time
from datetime import date, datetime, timedelta, timezone

import requests

from .config import ROOT, load_env
from .db import DB_LOCK, RAW_SCHEMAS
from .extract import _frame, _insert

HOST = "https://merchantapi.googleapis.com"
SCOPE = "https://www.googleapis.com/auth/content"
DEFAULT_KEY = "data/gmc-service-account.json"  # data/ is not in git
FIRST_DAYS = 180
LOOKBACK_DAYS = 7
PAGE = 5000
IST = timezone(timedelta(hours=5, minutes=30))
FIELDS = "date, offer_id, title, brand, category_l1, customer_country_code, marketing_method, clicks, impressions"


class GmcError(RuntimeError):
    pass


def settings() -> dict:
    try:
        env = load_env()
    except OSError:
        env = {}
    key = ROOT / (env.get("GMC_SERVICE_ACCOUNT_FILE") or DEFAULT_KEY)  # an absolute path stays as it is
    return {"account": re.sub(r"\D", "", env.get("GMC_ACCOUNT_ID") or ""), "key": key, "since": env.get("GMC_SINCE") or ""}


def configured() -> bool:
    s = settings()
    return bool(s["account"]) and s["key"].is_file()


def service_email() -> str | None:
    """The address to add in Merchant Center (not a secret; the rest of the key file is never read out)."""
    try:
        return json.loads(settings()["key"].read_text(encoding="utf-8")).get("client_email")
    except (OSError, ValueError, AttributeError):
        return None


def _session(key):
    try:
        from google.auth.transport.requests import AuthorizedSession
        from google.oauth2 import service_account
    except ImportError:
        raise GmcError("The google-auth package is missing. Run: pip install -r requirements.txt")
    try:
        return AuthorizedSession(service_account.Credentials.from_service_account_file(str(key), scopes=[SCOPE]))
    except (OSError, ValueError):
        raise GmcError("The key file is not a service account key (the JSON file downloaded from Google Cloud).")


def _hint(status: int) -> str:
    if status == 401:
        return " | Is the Cloud project registered? Run: python -m mi.cli gmc register <your Google email>, then wait 5 minutes."
    if status == 403:
        return " | Check that the Merchant API is enabled in the Cloud project and the service account is added in Merchant Center (Settings > Access and services)."
    return ""


class GmcClient:
    def __init__(self, session=None):
        s = settings()
        if not s["account"]:
            raise GmcError("GMC_ACCOUNT_ID is not set in .env")
        if session is None:
            if not s["key"].is_file():
                raise GmcError(f"Key file not found: {s['key']}")
            session = _session(s["key"])
        self.account, self.s = s["account"], session

    def _post(self, url: str, body: dict, retries: int = 4) -> dict:
        last = None
        for i in range(retries):
            try:
                r = self.s.post(url, json=body, timeout=90)
            except requests.RequestException as e:
                last = str(e)[:200]
                time.sleep(2 * (i + 1))
                continue
            except Exception as e:  # signing in failed (wrong or deleted key, clock off): trying again will not help
                raise GmcError(f"Could not sign in to Google: {str(e)[:200]}")
            if r.ok:
                return r.json()
            try:
                message = r.json()["error"]["message"]
            except (ValueError, KeyError, TypeError):
                message = r.text
            last = f"HTTP {r.status_code}: {str(message)[:250]}"
            if r.status_code not in (429, 500, 502, 503, 504):
                raise GmcError(last + _hint(r.status_code))
            time.sleep(min(60, 3 * 2 ** i))
        raise GmcError(f"Google did not answer after {retries} tries: {last}")

    def search(self, query: str, page_size: int = PAGE, one_page: bool = False):
        """The rows of a report query, all pages."""
        token = None
        while True:
            body = {"query": query, "pageSize": page_size, **({"pageToken": token} if token else {})}
            data = self._post(f"{HOST}/reports/v1/accounts/{self.account}/reports:search", body)
            yield from data.get("results") or []
            token = data.get("nextPageToken")
            if not token or one_page:
                return

    def register(self, developer_email: str) -> dict:
        """Tie the Cloud project to this Merchant Center account: needed once, and the account must have admin access."""
        return self._post(f"{HOST}/accounts/v1/accounts/{self.account}/developerRegistration:registerGcp", {"developerEmail": developer_email})


def query(since: date, until: date) -> str:
    return f"SELECT {FIELDS} FROM product_performance_view WHERE date BETWEEN '{since}' AND '{until}'"


def parse(row: dict) -> dict:
    """One report row (numbers arrive as text, the date as year / month / day)."""
    v = row.get("productPerformanceView") or {}
    d = v["date"]
    return {"date": f"{d['year']:04d}-{d['month']:02d}-{d['day']:02d}", "offer_id": v.get("offerId"), "title": v.get("title"), "brand": v.get("brand"),
            "category": v.get("categoryL1"), "country": v.get("customerCountryCode"), "marketing_method": v.get("marketingMethod"),
            "clicks": int(v.get("clicks") or 0), "impressions": int(v.get("impressions") or 0)}


def _money(v) -> float | None:
    micros = (v or {}).get("amountMicros")
    return int(micros) / 1_000_000 if micros else None


def parse_product(row: dict) -> dict:
    v = row.get("productView") or {}
    issues = []
    for i in v.get("itemIssues") or []:
        kind = i.get("type") or {}
        text = (kind.get("code") or "issue").replace("_", " ")
        attribute = (kind.get("canonicalAttribute") or "").split(":")[-1].replace("_", " ")
        issues.append(f"{text} ({attribute})" if attribute and attribute not in text else text)
    return {"offer_id": v.get("offerId"), "title": v.get("title"), "brand": v.get("brand"), "status": v.get("aggregatedReportingContextStatus"),
            "click_potential": v.get("clickPotential"), "availability": v.get("availability"), "price": _money(v.get("price")),
            "issues": "; ".join(dict.fromkeys(issues)) or None}


def parse_price(row: dict) -> dict:
    v = row.get("priceCompetitivenessProductView") or {}
    price, bench = v.get("price") or {}, v.get("benchmarkPrice") or {}
    same = price.get("currencyCode") == bench.get("currencyCode")  # two currencies cannot be compared
    return {"offer_id": v.get("offerId"), "country": v.get("reportCountryCode"), "price": _money(price), "benchmark": _money(bench) if same else None}


# table, what it is called in an error, query, how a row is read
SNAPSHOTS = [
    ("raw_gmc_products", "Product health",
     "SELECT id, offer_id, title, brand, aggregated_reporting_context_status, click_potential, availability, price, item_issues FROM product_view", parse_product),
    ("raw_gmc_prices", "Price comparison",
     "SELECT report_country_code, id, offer_id, price, benchmark_price FROM price_competitiveness_product_view", parse_price),
]


def _replace(con, table: str, rows: list[dict]) -> None:
    frame = _frame(rows, RAW_SCHEMAS[table])
    with DB_LOCK:
        con.execute("BEGIN TRANSACTION")
        try:
            con.execute(f"DELETE FROM {table}").fetchall()
            _insert(con, table, frame, ignore=False)
            con.execute("COMMIT")
        except Exception:
            con.execute("ROLLBACK")
            raise


def _meta_table(con) -> None:
    con.execute("CREATE TABLE IF NOT EXISTS etl_meta (k VARCHAR PRIMARY KEY, v VARCHAR)")


def sync(con, full: bool = False, client: GmcClient | None = None) -> dict:
    """Read the new days, then replace them in one transaction: a failed read or write keeps what was there.
    A snapshot report that fails keeps its old rows and is named in gmc_last_error; the clicks are still saved."""
    c = client or GmcClient()
    until = datetime.now(IST).date()
    first = date.fromisoformat(settings()["since"]) if settings()["since"] else until - timedelta(days=FIRST_DAYS)
    with DB_LOCK:
        last = con.execute("SELECT max(date) FROM raw_gmc_performance").fetchall()[0][0]
    since = first if (full or last is None) else max(first, last - timedelta(days=LOOKBACK_DAYS))
    rows = [parse(r) for r in c.search(query(since, until))]
    frame = _frame(rows, RAW_SCHEMAS["raw_gmc_performance"])
    with DB_LOCK:
        _meta_table(con)
        con.execute("BEGIN TRANSACTION")
        try:
            con.execute("DELETE FROM raw_gmc_performance WHERE date >= ?", [since]).fetchall()
            _insert(con, "raw_gmc_performance", frame, ignore=False)
            con.execute("COMMIT")
        except Exception:
            con.execute("ROLLBACK")
            raise
    failed, counts = [], {}
    for table, label, sql, read in SNAPSHOTS:
        try:
            found = [read(r) for r in c.search(sql, page_size=1000)]
        except GmcError as e:
            failed.append(f"{label} was not updated: {e}")
            continue
        _replace(con, table, found)
        counts[table] = len(found)
    with DB_LOCK:
        con.execute("INSERT OR REPLACE INTO etl_meta VALUES ('gmc_last_sync', ?)", [datetime.now().isoformat(timespec="seconds")]).fetchall()
        con.execute("DELETE FROM etl_meta WHERE k = 'gmc_last_error'").fetchall()
    if failed:
        record_error(con, GmcError(" ".join(failed)))
    print(f"[{datetime.now():%H:%M:%S}] merchant center: {len(rows)} daily rows since {since}, {counts.get('raw_gmc_products', 0)} products, "
          f"{counts.get('raw_gmc_prices', 0)} price comparisons", flush=True)
    return {"rows": len(rows), "since": str(since), "products": counts.get("raw_gmc_products"), "prices": counts.get("raw_gmc_prices")}


def record_error(con, err: Exception) -> None:
    with DB_LOCK:
        _meta_table(con)
        con.execute("INSERT OR REPLACE INTO etl_meta VALUES ('gmc_last_error', ?)", [str(err)[:400]]).fetchall()


def cli(args: list[str]) -> int:
    """python -m mi.cli gmc check | register <email> | sync"""
    cmd = args[0] if args else "check"
    try:
        if cmd == "register":
            if len(args) != 2 or "@" not in args[1] or args[1].endswith(".gserviceaccount.com"):
                print("Usage: python -m mi.cli gmc register <your Google account email>   (a person's or a group's address, not the service account)")
                return 2
            GmcClient().register(args[1])
            print("Registered. Wait about 5 minutes, then run: python -m mi.cli gmc check")
            return 0
        if cmd == "check":
            today = datetime.now(IST).date()
            c = GmcClient()
            rows = list(c.search(query(today - timedelta(days=7), today), page_size=5, one_page=True))
            print(f"It works: {service_email()} can read the reports of Merchant Center account {c.account}"
                  + ("." if rows else ". The last 7 days have no rows yet."))
            return 0
        if cmd == "sync":
            from .db import connect
            con = connect()
            try:
                print(sync(con, full="--full" in args))
            finally:
                con.close()
            return 0
    except GmcError as e:
        print(f"Did not work: {e}")
        return 1
    print(cli.__doc__)
    return 2
