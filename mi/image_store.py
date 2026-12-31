"""Product pictures for the two image scripts: the list, the local copies, and what was found.

Results live in data/images.sqlite (not the DuckDB file), so the scripts can run while the dashboard is open and a data refresh never drops them.
Copies are kept in data/product_images/. Pictures are only downloaded (GET); nothing is uploaded or written to Supabase.
"""
import hashlib
import importlib.util
import re
import sqlite3
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from urllib.parse import urlsplit

import requests

from .config import DATA_DIR, DB_PATH

STORE = DATA_DIR / "images.sqlite"
FILES = DATA_DIR / "product_images"
MAX_BYTES = 15_000_000
PAUSE = 0.3          # seconds between two requests to the same server
GIVE_UP = 8          # refusals in a row before a server is left alone for this run
AGENT = "Mozilla/5.0 (compatible; RoopseeImageCheck/1.0)"
JOBS = ("quality", "text")
NEEDS = {"quality": ("cv2", "PIL"), "text": ("rapidocr", "onnxruntime", "PIL")}  # optional: requirements-ocr.txt


def install_hint(job: str) -> str | None:
    """The command that installs what this check needs, or None when it is all there."""
    if all(importlib.util.find_spec(name) for name in NEEDS[job]):
        return None
    python = ".venv\\Scripts\\python" if sys.platform == "win32" else ".venv/bin/python"
    return f"{python} -m pip install -r requirements-ocr.txt"


def connect() -> sqlite3.Connection:
    DATA_DIR.mkdir(exist_ok=True)
    con = sqlite3.connect(STORE, timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.executescript("""
      CREATE TABLE IF NOT EXISTS images (product_id TEXT, url TEXT, position INTEGER, PRIMARY KEY (product_id, url));
      CREATE TABLE IF NOT EXISTS quality (url TEXT PRIMARY KEY, status TEXT, note TEXT, width INTEGER, height INTEGER, bytes INTEGER,
        sharpness REAL, fill REAL, phash TEXT, flags TEXT, checked_at TEXT);
      CREATE TABLE IF NOT EXISTS texts (url TEXT PRIMARY KEY, status TEXT, note TEXT, text TEXT, confidence REAL, read_at TEXT);
      CREATE TABLE IF NOT EXISTS jobs (name TEXT PRIMARY KEY, pid INTEGER, done INTEGER, total INTEGER, message TEXT, updated REAL);
    """)
    return con


def image_urls(images: str | None) -> list[str]:
    """The links in the product sheet's Images cell, in order, once each."""
    urls = re.split(r"\s*\|\s*|[,\s]+(?=https?://)", (images or "").strip())
    return list(dict.fromkeys(u.strip() for u in urls if u.strip().startswith(("https://", "http://"))))


def sync(con: sqlite3.Connection, products: list[tuple]) -> int:
    """Replace the list of pictures with what the product sheet holds now. `products` = (product_id, images cell)."""
    rows = [(pid, url, n) for pid, images in products for n, url in enumerate(image_urls(images), 1)]
    with con:
        con.execute("DELETE FROM images")
        con.executemany("INSERT OR IGNORE INTO images VALUES (?, ?, ?)", rows)
    return len(rows)


def sync_from_catalog(con: sqlite3.Connection) -> int:
    """For the command line: read the list from the DuckDB file. While the dashboard has that file open, the list it saved earlier is used."""
    import duckdb
    try:
        duck = duckdb.connect(str(DB_PATH), read_only=True)
    except duckdb.Error:
        count = con.execute("SELECT count(*) FROM images").fetchone()[0]
        if not count:
            raise SystemExit("The dashboard has the data file open and no picture list is saved yet: open Ingredient Intelligence > Images once, then run again.")
        return count
    try:
        return sync(con, duck.execute("SELECT product_id, images FROM raw_catalog_master WHERE product_id IS NOT NULL").fetchall())
    finally:
        duck.close()


def local_path(url: str):
    return FILES / f"{hashlib.sha1(url.encode()).hexdigest()}.img"


class Refused(Exception):
    """The server turned the request away: says nothing about the picture itself."""


class Downloader:
    """One request at a time per server, with a pause; a server that keeps refusing is skipped for the rest of the run."""

    def __init__(self):
        self._hosts: dict = {}
        self._guard = threading.Lock()

    def fetch(self, url: str) -> bytes:
        path = local_path(url)
        if path.exists():
            return path.read_bytes()
        host = urlsplit(url).netloc
        with self._guard:
            state = self._hosts.setdefault(host, {"lock": threading.Lock(), "refused": 0, "session": requests.Session()})
        with state["lock"]:
            if state["refused"] >= GIVE_UP:
                raise Refused(f"{host} stopped answering")
            time.sleep(PAUSE)
            try:
                with state["session"].get(url, headers={"User-Agent": AGENT, "Accept": "image/*,*/*"}, timeout=30, stream=True) as r:
                    if r.status_code in (401, 403, 429) or r.status_code >= 500:
                        state["refused"] += 1
                        raise Refused(f"{host} answered {r.status_code}")
                    if not r.ok:
                        raise ValueError(f"link answered {r.status_code}")
                    if not r.headers.get("content-type", "").startswith(("image", "application/octet-stream", "binary")):
                        raise ValueError("link is not a picture")
                    data = r.raw.read(MAX_BYTES + 1, decode_content=True)
            except requests.RequestException as e:
                state["refused"] += 1
                raise Refused(f"{host}: {type(e).__name__}") from e
            state["refused"] = 0
        if len(data) > MAX_BYTES:
            raise ValueError("picture is over 15 MB")
        FILES.mkdir(parents=True, exist_ok=True)
        part = path.with_suffix(f".{threading.get_ident()}.part")
        part.write_bytes(data)
        part.replace(path)
        return data


def progress(con: sqlite3.Connection, name: str, done: int, total: int, message: str = "") -> None:
    import os
    with con:
        con.execute("INSERT OR REPLACE INTO jobs VALUES (?, ?, ?, ?, ?, ?)", [name, os.getpid(), done, total, message, time.time()])


def run(name: str, table: str, work, limit: int | None = None, redo: bool = False, workers: int = 6, say=print) -> dict:
    """Run `work(url, download) -> dict of columns` over every picture that has no result in `table` yet (refused ones are tried again).
    Downloads happen on several servers at once; results are written from this thread only."""
    con = connect()
    sync_from_catalog(con)
    keep = "" if redo else f" AND url NOT IN (SELECT url FROM {table} WHERE status <> 'refused')"
    urls = [r[0] for r in con.execute(f"SELECT url FROM images WHERE 1=1{keep} GROUP BY url ORDER BY min(position), url")]
    if limit:
        urls = urls[:limit]
    get = Downloader()
    out = {"done": 0, "ok": 0, "broken": 0, "refused": 0}
    progress(con, name, 0, len(urls), "starting")

    def one(url):
        try:
            return url, {"status": "ok", **work(url, get.fetch)}
        except Refused as e:
            return url, {"status": "refused", "note": str(e)}
        except Exception as e:  # a broken link or an unreadable file is a result, not a crash
            return url, {"status": "broken", "note": str(e)[:200]}

    stamp = "checked_at" if table == "quality" else "read_at"
    with ThreadPoolExecutor(workers) as pool:
        for future in as_completed([pool.submit(one, u) for u in urls]):
            url, row = future.result()
            row = {"url": url, **row, stamp: datetime.now().isoformat(timespec="seconds")}
            with con:
                con.execute(f"INSERT OR REPLACE INTO {table} ({', '.join(row)}) VALUES ({', '.join('?' for _ in row)})", list(row.values()))
            out["done"] += 1
            out[row["status"]] += 1
            progress(con, name, out["done"], len(urls), f"{out['broken']} broken, {out['refused']} refused")
            if out["done"] % 50 == 0 or out["done"] == len(urls):
                say(f"{out['done']}/{len(urls)}  ok {out['ok']}  broken {out['broken']}  refused {out['refused']}", flush=True)
    progress(con, name, out["done"], len(urls), "finished")
    con.close()
    return out


def arguments(description: str):
    import argparse
    p = argparse.ArgumentParser(description=description)
    p.add_argument("--limit", type=int, help="only the first N pictures that are still waiting")
    p.add_argument("--redo", action="store_true", help="look at every picture again, not only new ones")
    return p.parse_args()
