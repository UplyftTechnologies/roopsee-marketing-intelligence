"""Read-only Supabase REST client. Deliberately exposes GET only - the pipeline can never write to production."""
import time
import requests
from .config import supabase_creds


class ReadOnlySupabase:
    def __init__(self):
        self.url, key = supabase_creds()
        self._headers = {"apikey": key, "Authorization": f"Bearer {key}"}
        self._s = requests.Session()

    def select(self, table: str, params: dict, retries: int = 5) -> list[dict]:
        last = None
        for i in range(retries):
            try:
                r = self._s.get(f"{self.url}/rest/v1/{table}", params=params, headers=self._headers, timeout=90)
                if r.ok:
                    return r.json()
                last = f"{r.status_code} {r.text[:150]}"
            except requests.RequestException as e:
                last = repr(e)
            time.sleep(1.5 * (i + 1))
        raise RuntimeError(f"GET {table} failed after {retries} tries: {last}")

    def count(self, table: str, params: dict, retries: int = 2, timeout: int = 30) -> int:
        """How many rows match `params` (filters only), without reading them: one GET asking for the exact count and a single row."""
        headers = {**self._headers, "Prefer": "count=exact", "Range-Unit": "items", "Range": "0-0"}
        last = None
        for i in range(retries):
            try:
                r = self._s.get(f"{self.url}/rest/v1/{table}", params={**params, "select": "id", "limit": 1}, headers=headers, timeout=timeout)
                if r.ok:
                    return int(r.headers["Content-Range"].rsplit("/", 1)[1])  # "0-0/1234", or "*/0" when nothing matches
                last = f"{r.status_code} {r.text[:150]}"
            except (requests.RequestException, KeyError, ValueError) as e:
                last = repr(e)
            time.sleep(1.0 * (i + 1))
        raise RuntimeError(f"COUNT {table} failed after {retries} tries: {last}")
