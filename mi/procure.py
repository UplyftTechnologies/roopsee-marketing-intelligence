"""Procurement tab: what each catalogue product costs on the sites we could buy it from.

Read the same way as Price intelligence (public pages, robots.txt respected, a pause between pages) but kept completely apart from it, in
data/procurement.json (never touched by a data rebuild; shared between computers through mi/procure_sync.py when a key is set):
  prices[product][site]    the listing found: name, price, in_stock, url, sure, checked
  decisions[product][site] your choice: pin (the right link) and rejected (links that are not the product); never guessed again

The Face Shop and Beauty Matters publish their whole product list with prices (/products.json). Kindlife lists each brand's products with their
prices on the brand's page. Maccaron is read page by page: the sitemap link is matched by name, then the page's own brand, name and barcode decide.
A match is "sure" when the barcodes agree, or brand + name + size all fit. Only sure, in-stock listings are picked as the place to buy.
"""
from __future__ import annotations

import json
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

from fastapi import HTTPException
from pydantic import BaseModel

from . import price_sites as P, price_sync as S, procure_sync as Y
from .core import app
from .prices import price_catalogue

SITES = {"maccaron": "Maccaron", "faceshop": "The Face Shop", "beautymatters": "Beauty Matters", "kindlife": "Kindlife"}
BASE = {"maccaron": "https://maccaron.in", "faceshop": "https://thefaceshop.in", "beautymatters": "https://beautymatters.in", "kindlife": "https://www.kindlife.in"}
SHOPIFY = ("faceshop", "beautymatters")
FILE = Path(__file__).resolve().parent.parent / "data" / "procurement.json"
NOT_SOLD = "none"     # a choice's pin when you said the shop does not sell the product
TRIES = 3             # pages opened per product and site before giving up
SEARCH_AFTER = 7 * 86400  # a product not found is looked for again after a week (or with "Search again")
MAX_BLOCKS = 4        # refusals in a row before a site is stopped for this run
BEAT_SECONDS = 30     # while sharing: keep the lock and send what has been read, this often
LOST_AFTER = 4 * 60   # seconds without reaching Supabase before the run stops (the lock lapses after 5 minutes)
LINKS_KEPT = 6 * 3600  # seconds a sitemap stays in memory, so refreshing one product is quick
JOB = {"running": False, "stop": False, "product": None, "sites": {}}
LOCK = threading.RLock()
_LINKS: dict = {}


# ---------------------------------------------------------------- storage
def _load() -> dict:
    with LOCK:
        try:
            data = json.loads(FILE.read_text(encoding="utf-8"))
        except FileNotFoundError:
            data = {}
        return {**{k: data.get(k) or {} for k in ("prices", "decisions", "pending", "shared", "looked")}, "updated": data.get("updated")}


def _save(data: dict) -> None:
    FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    for attempt in range(20):  # Windows refuses while another program (antivirus, a second dashboard) has the file open for a moment
        try:
            os.replace(tmp, FILE)
            return
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(0.25)


def _keep(pid: str, site: str, hit: dict | None) -> None:
    """Store what a run found. A link rejected while the run was going is not brought back, and a pinned link is not replaced."""
    with LOCK:
        data = _load()
        d = (data["decisions"].get(pid) or {}).get(site) or {}
        row = data["prices"].setdefault(pid, {})
        now = datetime.now().isoformat(timespec="seconds")
        if hit and hit["url"] not in d.get("rejected", []) and (not d.get("pin") or hit["url"] == d["pin"]):
            row[site] = {**hit, "sure": hit["sure"] or hit["url"] == d.get("pin"), "checked": now}
        else:
            row.pop(site, None)
            data["looked"][Y.key(pid, site)] = time.time()
        data["updated"] = now
        if Y.enabled():
            data["pending"][Y.key(pid, site)] = {"hit": row.get(site), "at": datetime.now().isoformat()}  # exact: the newest reading wins
        _save(data)


# ---------------------------------------------------------------- matching
def _sizes(p: dict) -> set:
    return P.sizes_in(p.get("size")) or P.sizes_in(p.get("name"))


def _barcode(v) -> str:
    v = str(v or "").strip()
    return v if re.fullmatch(r"\d{8,14}", v) else ""


FILLER = {"pct", "face", "skin"}  # words that one side adds and the other leaves out


def _title(name: str) -> str:
    """Kindlife titles read "Product | Brightening | Travel friendly | 30ml": keep the product and the size."""
    parts = str(name).split("|")
    return " ".join([parts[0], *[x for x in parts[1:] if P.sizes_in(x)]])


def _plain(text: str, brand: str) -> str:
    """A name ready to compare: no brand written as one word ("dralthea"), no filler, and "02" read as "2"."""
    drop = set(P.brand_keys(brand)) | set(P.norm(brand).replace(".", " ").split()) | FILLER
    return " ".join(re.sub(r"^0+(?=\d)", "", w) for w in P.norm(text).split() if re.sub(r"[^a-z0-9]", "", w) not in drop and w not in drop)


def _head(name: str, brand: str) -> str | None:
    """The product part of a long sheet name, before its description ("147 Barrier Cream: rich ceramide ...")."""
    head = re.split(r"[:|(]| - | for | with ", str(name), maxsplit=1, flags=re.I)[0]
    words = set(_plain(head, brand).split()) - set(P.norm(brand).split())
    return head if head != name and len(words) >= 3 else None


def compare(p: dict, name: str) -> tuple[float, float, float, str | None]:
    """(score 0..1, share of our words found, share of their words found, our short name)."""
    brand, theirs = p.get("brand"), _plain(_title(name), p.get("brand"))
    head = _head(p["name"], brand)
    full = _plain(p["name"], brand)
    a, b = P.coverage(full, brand, theirs)
    score = max(P.score(x, brand, theirs) for x in [full, *([_plain(head, brand)] if head else [])])
    return score, a, b, head


def _swapped(ours: str, theirs: str) -> bool:
    """Two short names that each have a word the other lacks are two variants (Aloe mask, Blueberry mask)."""
    def words(x):
        return {w[:6] for w in P.tokens(P.SIZE_RE.sub(" ", x)) if not w[0].isdigit() and w not in ("gm", "ml")}
    a, b = words(ours), words(theirs)
    return len(a) <= 6 and bool(a - b) and bool(b - a)


def near_expiry(name: str) -> bool:
    """Short-dated or damaged stock sold cheap: shown for review, never picked as the place to buy."""
    return bool(re.search(r"near[\s-]*expiry|short[\s-]*expiry|expiring|damaged (box|pack)", str(name).lower()))


def judge(p: dict, brand: str, name: str, barcode: str = "") -> tuple[float, bool] | None:
    """(rank, sure) of a listing for our product, or None when it is not it."""
    if _barcode(p.get("barcode")) and _barcode(barcode) == _barcode(p.get("barcode")):
        return 3.0, not near_expiry(name)
    text = P.norm(f"{brand} {name}")
    if not P.brand_in(p.get("brand"), text):
        return None
    size = P.size_verdict(_sizes(p), P.sizes_in(P.fix_sizes(text, _sizes(p))))
    if size == "different":
        return None
    score, a, b, head = compare(p, name)
    theirs = _plain(_title(name), p.get("brand"))
    swapped = _swapped(_plain(p["name"], p.get("brand")), theirs)
    sure = size == "same" and ((a >= 0.85 and b >= 0.8) or (b >= 0.95 and a >= 0.5))
    if not sure and head and size == "same" and b >= 0.95:  # every word of their title is in our name, and our short name is all there
        sure = P.coverage(_plain(head, p.get("brand")), p.get("brand"), theirs)[0] >= 0.85
    sure = sure and _pack(p["name"]) == _pack(_title(name)) and not _other_number(p["name"], _title(name)) and not swapped and not near_expiry(name)
    shared = round(b * len(set(theirs.split()) - set(P.norm(p.get("brand")).split())))
    if sure or (not swapped and (score >= 0.6 or (b >= 0.75 and shared >= 3))):
        return score + sure, sure
    return None


def _pack(name: str) -> bool:
    """A combo or multi-pack: never the same thing as a single piece."""
    return bool(re.search(r"\b(combo|kit|duo|trio|set of|pack of [2-9])\b|\+\s*\d+\s*(ml|g)\b|\bx\s*[2-9]\b", str(name).lower()))


def _other_number(ours: str, theirs: str) -> bool:
    """Both names carry numbers or single letters (shade, strength, SPF, vitamin) and each has one the other lacks:
    No.23 is not No.27, 0.3% is not 0.6%, Vitamin A is not Vitamin B."""
    def numbers(x):
        text = P.SIZE_RE.sub(" ", P.norm(x))
        return {n.lstrip("0") for n in re.findall(r"\d+(?:\.\d+)?", text)} | set(re.findall(r"(?<=vitamin )[a-z]\b", text))
    a, b = numbers(ours), numbers(theirs)
    return bool(a - b) and bool(b - a)


def best_listing(p: dict, listings: list[dict], decision: dict) -> dict | None:
    pin = decision.get("pin")
    if pin:
        return next(({**x, "sure": True} for x in listings if _same_link(x["url"], pin)), None)
    found = [(j, x) for x in listings if x["url"] not in decision.get("rejected", []) and (j := judge(p, x["brand"], x["name"], x["barcode"]))]
    if not found:
        return None
    (_, sure), x = max(found, key=lambda f: (f[0][1], f[0][0], f[1]["in_stock"]))
    return {**x, "sure": sure}


def _same_link(url: str, pin: str) -> bool:
    """A pasted shop link without ?variant= means any size of that product page."""
    return url == pin or ("variant=" not in pin and url.split("?")[0] == pin.split("?")[0])


def _out(x: dict) -> dict:
    return {k: x[k] for k in ("name", "price", "in_stock", "url", "sure")}


# ---------------------------------------------------------------- reading
def shopify_listings(site: str, products: list[dict]) -> list[dict]:
    """One entry per size / shade of a /products.json page."""
    out = []
    for item in products:
        for v in item["variants"]:
            title = "" if v["title"] == "Default Title" else v["title"]
            price = P._num(v.get("price"))
            if price:
                out.append({"brand": item.get("vendor") or "", "name": f"{item['title']} {title}".strip(), "barcode": str(v.get("sku") or ""),
                            "price": price, "in_stock": bool(v.get("available")), "url": f"{BASE[site]}/products/{item['handle']}?variant={v['id']}"})
    return out


def read_page(body: str) -> dict:
    """A Maccaron or Kindlife product page (its structured data)."""
    ld = P._ld_product(body)
    offer = ld.get("offers") or {}
    offer = (offer[0] if offer else {}) if isinstance(offer, list) else offer
    price = P._num(offer.get("price") or offer.get("lowPrice"))
    if not ld.get("name") or not price:
        raise ValueError("page layout not recognised (no product price)")
    brand = ld.get("brand")
    return {"brand": (brand.get("name") if isinstance(brand, dict) else brand) or "", "name": ld["name"], "barcode": str(ld.get("sku") or ""),
            "price": price, "in_stock": "instock" in str(offer.get("availability") or "").lower()}


def link_words(url: str) -> str:
    path = re.sub(r"/\d+$", "", url.rstrip("/"))
    return P.norm(path.rsplit("/", 1)[-1].replace("-", " ").replace("_", " "))


def _links(site: str) -> list[tuple[str, str]]:
    kept = _LINKS.get(site)
    if kept and time.time() - kept[0] < LINKS_KEPT:
        return kept[1]

    def locs(u):
        return re.findall(r"<loc>\s*([^<]+?)\s*</loc>", P.fetch(u, timeout=120))
    if site == "kindlife":
        urls = [u for u in locs(f"{BASE[site]}/sitemap.xml") if "?" not in u]
    else:
        urls = []
        for f in locs(f"{BASE[site]}/sitemaps/products-index.xml"):
            if JOB["stop"]:
                return []
            P.pause()
            urls += locs(f)
    out = [(u, link_words(u)) for u in urls]
    if not out:
        raise ValueError("the product list is empty")
    _LINKS[site] = (time.time(), out)
    return out


def candidates(p: dict, links: list, rejected: list) -> list[str]:
    """Maccaron: the links worth opening (they start with the brand). The page itself then decides."""
    ours, found = _sizes(p), []
    for url, words in links:
        if url not in rejected and P.brand_in(p.get("brand"), words):
            j = judge(p, "", P.fix_sizes(words, ours))
            if j:
                found.append((j[1], j[0], url))
    return [u for _, _, u in sorted(found, reverse=True)[:TRIES]]


def _shopify(site: str, products: list[dict], st: dict) -> None:
    listings = []
    for page in range(1, 40):
        batch = json.loads(P.fetch(f"{BASE[site]}/products.json?limit=250&page={page}"))["products"]
        listings += shopify_listings(site, batch)
        if len(batch) < 250 or JOB["stop"]:
            break
        P.pause()
    if JOB["stop"]:
        return
    if not listings:
        raise ValueError("the product list is empty")
    decisions = _load()["decisions"]
    for p in products:
        hit = best_listing(p, listings, (decisions.get(p["product_id"]) or {}).get(site) or {})
        _keep(p["product_id"], site, hit and _out(hit))
        st["done"] += 1


def kindlife_items(body: str) -> list[dict]:
    """The products a Kindlife brand page lists (its structured data): name, price and stock."""
    for blk in re.findall(r"<script[^>]+application/ld\+json[^>]*>(.*?)</script>", body, re.S):
        try:
            d = json.loads(blk, strict=False)
        except ValueError:
            continue
        for x in d if isinstance(d, list) else [d]:
            if not isinstance(x, dict) or x.get("@type") != "CollectionPage":
                continue
            out = []
            for item in (x.get("mainEntity") or {}).get("itemListElement") or []:
                offer = item.get("offers") or {}
                price = P._num(offer.get("price") or offer.get("lowPrice"))
                if price and item.get("url") and item.get("name"):
                    out.append({"brand": (item.get("brand") or {}).get("name") or "", "name": item["name"], "barcode": "", "price": price,
                                "in_stock": "instock" in str(offer.get("availability") or "").lower(), "url": item["url"]})
            return out
    return []


def brand_page(brand: str, links: list) -> str | None:
    """The brand's own page among the site's addresses (/axis-y/, /dot-and-key/)."""
    keys = P.brand_keys(brand)
    for url, _ in links:
        if url.rstrip("/").count("/") == 3:
            slug = re.sub(r"^the-", "", url.rstrip("/").rsplit("/", 1)[1])
            if re.sub(r"[^a-z0-9]", "", slug) in keys:
                return url
    return None


def _brand_listings(url: str) -> list[dict]:
    out, seen = [], set()
    for page in range(1, 20):
        P.pause()
        try:
            got = kindlife_items(P.fetch(url if page == 1 else f"{url}page-{page}/"))
        except P.PageGone:
            break
        new = [x for x in got if x["url"] not in seen]
        out += new
        seen |= {x["url"] for x in new}
        if len(got) < 24 or not new:
            break
    return out


def product_links(p: dict, links: list, rejected: list) -> list[str]:
    """Kindlife links that name the product (without the brand). Brand pages leave some products out, so these are the second try."""
    ours, found = _sizes(p), []
    for url, words in links:
        words = P.fix_sizes(words, ours)
        if url in rejected or P.size_verdict(ours, P.sizes_in(words)) == "different":
            continue
        score, a, b, _ = compare(p, words)
        shared = round(b * len(set(_plain(words, p.get("brand")).split())))
        if score >= 0.6 and shared >= 3 and not _swapped(_plain(p["name"], p.get("brand")), _plain(words, p.get("brand"))):
            found.append((b, a, url))
    return [u for _, _, u in sorted(found, reverse=True)[:2]]


def _kindlife(site: str, products: list[dict], st: dict, recheck: bool) -> None:
    """Each brand's page lists its products with their prices. When that gives no trusted match, the product's own page is tried."""
    links, pages, blocked = _links(site), {}, 0
    for p in products:
        if JOB["stop"]:
            return
        pid = p["product_id"]
        data = _load()
        d = (data["decisions"].get(pid) or {}).get(site) or {}
        saved = (data["prices"].get(pid) or {}).get(site)
        pin, rejected = d.get("pin"), d.get("rejected", [])
        brand = brand_page(p.get("brand"), links)
        hit, unread = None, False
        try:
            if brand and brand not in pages and pin != NOT_SOLD:
                pages[brand] = _brand_listings(brand)
            hit = best_listing(p, pages.get(brand) or [], d)
            if pin == NOT_SOLD or (hit and hit["sure"]):
                urls = []
            elif pin:
                urls = [pin]
            else:
                urls = [saved["url"]] if saved and saved["url"] not in rejected else []
                recent = time.time() - data["looked"].get(Y.key(pid, site), 0) < SEARCH_AFTER
                if brand and (recheck or (not saved and not recent)):
                    urls += [u for u in product_links(p, links, rejected) if u not in urls]
            for url in urls:
                P.pause()
                try:
                    got = read_page(P.fetch(url))
                except P.PageGone:
                    continue
                except ValueError:
                    unread = True
                    continue
                j = (3.0, True) if pin else judge(p, got["brand"], got["name"], got["barcode"])
                if j and (not hit or j[1]):
                    hit = {**got, "url": url, "sure": j[1]}
                if j and j[1]:
                    break
            blocked = 0
        except P.Blocked:
            blocked += 1
            if blocked >= MAX_BLOCKS:
                raise
            continue
        except Exception:  # not read this time: the price we had is kept
            st["failed"] += 1
            continue
        if hit or not unread:
            _keep(pid, site, hit and _out(hit))
        st["done"] += 1
        if st["done"] >= 40 and pages and not any(pages.values()):
            raise ValueError("no brand page lists any product: the site may have changed")


def _pages(site: str, products: list[dict], st: dict, recheck: bool) -> None:
    links, blocked = None, 0
    for p in products:
        if JOB["stop"]:
            return
        data = _load()
        d = (data["decisions"].get(p["product_id"]) or {}).get(site) or {}
        saved = (data["prices"].get(p["product_id"]) or {}).get(site)
        if not d.get("pin") and not recheck:
            if not saved and time.time() - data["looked"].get(Y.key(p["product_id"], site), 0) < SEARCH_AFTER:
                st["done"] += 1
                continue
        if d.get("pin"):
            urls = [] if d["pin"] == NOT_SOLD else [d["pin"]]
        elif saved and saved["sure"] and saved["url"] not in d.get("rejected", []):
            urls = [saved["url"]]  # already matched: only its price is read again
        else:
            if links is None:
                links = _links(site)
            urls = candidates(p, links, d.get("rejected", []))
        hit, rank, unread = None, 0, False
        for url in urls:
            P.pause()
            try:
                got = read_page(P.fetch(url))
                blocked = 0
            except P.PageGone:
                continue
            except P.Blocked:
                blocked += 1
                if blocked >= MAX_BLOCKS:
                    raise
                unread = True
                continue
            except Exception:
                unread = True
                st["failed"] += 1
                continue
            j = (3.0, True) if d.get("pin") else judge(p, got["brand"], got["name"], got["barcode"])
            if j and j[0] > rank:
                hit, rank = _out({**got, "url": url, "sure": j[1]}), j[0]
            if j and j[1]:
                break
        if hit or not unread:  # a page that could not be read keeps the price we had
            _keep(p["product_id"], site, hit)
        st["done"] += 1


def _beat(token: str, done: threading.Event) -> None:
    """While a shared run is going: keep the lock and send what has been read. Stops the run if the lock is lost."""
    reached = time.monotonic()
    while not done.wait(BEAT_SECONDS):
        try:
            if not S.remote().rpc("mi_price_proc_lock_renew", {"p_token": token}):
                JOB.update(stop=True, error="Another computer took over: this one stopped.")
                return
            reached = time.monotonic()
            Y.push(sys.modules[__name__])
            Y.STATE["error"] = None
        except (S.Unreachable, S.Refused) as e:
            Y.STATE["error"] = str(e)
            if time.monotonic() - reached > LOST_AFTER:
                JOB.update(stop=True, error="Supabase could not be reached for several minutes: the run stopped.")
                return


def _run(products: list[dict], sites: list[str], token: str | None = None, recheck: bool = False) -> None:
    done = threading.Event()
    beat = threading.Thread(target=_beat, args=(token, done), daemon=True) if token else None
    if beat:
        beat.start()

    def one(site):
        st = JOB["sites"][site]
        try:
            if site in SHOPIFY:  # the whole price list comes in one go, so it is always matched afresh
                _shopify(site, products, st)
            elif site == "kindlife":
                _kindlife(site, products, st, recheck)
            else:
                _pages(site, products, st, recheck)
        except P.Blocked as e:
            st["error"] = f"the site refused our requests ({e}); try again later"
        except Exception as e:
            st["error"] = f"{type(e).__name__}: {str(e)[:150]}"
        if not st["error"] and st["failed"] >= 10 and st["failed"] > 0.3 * st["done"]:
            st["error"] = f"{st['failed']} pages could not be read: the site may have changed"

    try:
        with ThreadPoolExecutor(len(sites)) as ex:
            list(ex.map(one, sites))
    finally:
        done.set()
        if beat:
            beat.join(timeout=60)
        try:
            if token:
                Y.push(sys.modules[__name__])
                S.remote().rpc("mi_price_proc_lock_release", {"p_token": token})
        except (S.Unreachable, S.Refused) as e:
            Y.STATE["error"] = f"Saved here, but not all of it has reached Supabase ({e}). It is sent the next time the tab syncs."
        finally:
            JOB["running"] = False


def _take_turn() -> str | None:
    """With sharing on: get up to date and take the lock. Refuses while another computer is reading the shops."""
    if not S.enabled():
        return None
    out = Y.sync(sys.modules[__name__])
    if out.get("needs_sql"):
        return None
    if out.get("error"):
        raise HTTPException(503, f"{out['error']}. Not started while the shared data cannot be reached, so computers do not drift apart.")
    try:
        got = S.remote().rpc("mi_price_proc_lock_acquire", {"p_host": S.me()})
    except (S.Unreachable, S.Refused) as e:
        raise HTTPException(503, str(e))
    if not got.get("ok"):
        raise HTTPException(409, f"{got.get('holder') or 'Another computer'} is reading procurement prices. Their results appear here when you sync.")
    return got["token"]


def start(products: list[dict], sites: list[str], product_id: str | None = None, wait: bool = False, recheck: bool = False) -> dict:
    with LOCK:
        if JOB["running"]:
            raise HTTPException(409, "Procurement prices are already being read")
        token = _take_turn()
        JOB.update(running=True, stop=False, error=None, product=product_id, sites={s: {"done": 0, "total": len(products), "failed": 0, "error": None} for s in sites})
    if wait:
        _run(products, sites, token, recheck)
    else:
        threading.Thread(target=_run, args=(products, sites, token, recheck), daemon=True).start()
    return JOB


# ---------------------------------------------------------------- API
@app.post("/api/procurement/refresh")
def procurement_refresh(product_id: str | None = None, site: str | None = None, recheck: bool = False):
    """recheck = also search again for what was not found or is waiting for review. One product is always searched."""
    if site and site not in SITES:
        raise HTTPException(400, f"site must be one of {list(SITES)}")
    products = [p for p in price_catalogue() if not product_id or p["product_id"] == product_id]
    if not products:
        raise HTTPException(404, "unknown product" if product_id else "No products yet: press Refresh (top right) first")
    return start(products, [site] if site else list(SITES), product_id, recheck=recheck or bool(product_id))


@app.post("/api/procurement/stop")
def procurement_stop():
    if JOB["running"]:
        JOB["stop"] = True
    return JOB


class Decision(BaseModel):
    product_id: str
    site: str
    action: str  # confirm | reject | link | clear | notsold
    url: str | None = None


def clean_link(site: str, url: str) -> str | None:
    u = str(url or "").strip()
    host = BASE[site].split("//")[1].removeprefix("www.")
    m = re.match(r"https?://(?:www\.)?([^/?#]+)(/[^?#]+)(\?[^#]*)?", u)
    if not m or m.group(1).lower() != host:
        return None
    path, variant = m.group(2), re.search(r"[?&]variant=(\d+)", m.group(3) or "")
    if site in SHOPIFY:
        handle = re.search(r"/products/([^/]+)", path)
        if not handle:
            return None
        path = f"/products/{handle.group(1)}" + (f"?variant={variant.group(1)}" if variant else "")
    return BASE[site] + path


@app.post("/api/procurement/match")
def procurement_match(body: Decision):
    """Your decision on a match. A pasted link is read by refreshing that product."""
    if body.site not in SITES or body.action not in ("confirm", "reject", "link", "clear", "notsold"):
        raise HTTPException(400, "unknown site or action")
    url = None
    if body.action not in ("clear", "notsold"):
        url = clean_link(body.site, body.url)
        if not url:
            raise HTTPException(400, f"Paste a {SITES[body.site]} product link ({BASE[body.site]}/...)")
    with LOCK:
        data = _load()
        decisions = data["decisions"].setdefault(body.product_id, {})
        old = decisions.get(body.site) or {}
        d = {**old, "rejected": list(old.get("rejected", []))}
        row = data["prices"].setdefault(body.product_id, {})
        hit = row.get(body.site)
        if body.action in ("confirm", "link"):
            d["pin"] = url
            d["rejected"] = [x for x in d["rejected"] if x != url]
        elif body.action == "reject":
            d.pop("pin", None)
            d["rejected"] = sorted({*d["rejected"], url})
        elif body.action == "notsold":
            d["pin"] = NOT_SOLD
        else:
            d = {"rejected": [], **({"version": old["version"]} if old.get("version") else {})}
        if Y.enabled():
            d = _share_choice(body, d)
        decisions[body.site] = d
        if body.action in ("confirm", "link"):
            if hit and hit["url"] == url:
                hit["sure"] = True
            else:
                row.pop(body.site, None)
        elif body.action in ("reject", "notsold"):
            row.pop(body.site, None)
        _save(data)
    return {"ok": True}


def _share_choice(body: Decision, d: dict) -> dict:
    """Save a choice in Supabase before keeping it here; refused when someone else changed it meanwhile."""
    try:
        res = S.remote().rpc("mi_price_proc_save_choice", {"p_product": body.product_id, "p_site": body.site, "p_pin": d.get("pin"),
                                                          "p_rejected": d.get("rejected", []), "p_expected": d.get("version") or 0, "p_by": S.me()})
    except (S.Unreachable, S.Refused) as e:
        raise HTTPException(503, f"{e}. Your choice was not saved: try again.")
    if not res["saved"]:
        data = _load()
        data["decisions"].setdefault(body.product_id, {})[body.site] = Y.choice_of(res["row"])
        _save(data)
        raise HTTPException(409, f"{res['row'].get('updated_by') or 'Someone else'} changed this match just now, so yours was not saved.")
    return Y.choice_of(res["row"])


def apply_choice(hit: dict, d: dict) -> dict | None:
    """A listing as it shows after the choices made on any computer."""
    if hit["url"] in d.get("rejected", []):
        return None
    if d.get("pin"):
        return {**hit, "sure": True} if _same_link(hit["url"], d["pin"]) else None
    return hit


@app.post("/api/procurement/sync")
def procurement_sync():
    return Y.sync(sys.modules[__name__])


@app.get("/api/procurement")
def procurement():
    data = _load()
    rows = []
    for p in price_catalogue():
        pid = p["product_id"]
        decisions = data["decisions"].get(pid) or {}
        sites = {s: v for s, hit in (data["prices"].get(pid) or {}).items() if (v := apply_choice(hit, decisions.get(s) or {}))}
        for v in sites.values():  # what the review tab shows about a suggestion
            v["score"] = compare(p, v["name"])[0]
            v["size_match"] = P.size_verdict(_sizes(p), P.sizes_in(v["name"]))
        buy = [(v["price"], s) for s, v in sites.items() if v["in_stock"] and v["sure"]]
        price, best = min(buy) if buy else (None, None)
        ours = p["price"]
        saving = round(ours - price, 2) if price and ours else None
        rows.append({**{k: p[k] for k in ("product_id", "name", "brand", "category", "size", "mrp", "image")}, "our_price": ours, "sites": sites,
                     "decisions": {s: d for s, d in decisions.items() if d.get("pin") or d.get("rejected")}, "best": best, "best_price": price, "saving": saving,
                     "saving_pct": round(saving / ours, 4) if saving is not None else None})
    sharing = {"enabled": S.enabled(), **Y.STATE}
    return {"rows": rows, "sites": SITES, "updated": data["updated"], "job": JOB, "sharing": sharing}
