"""The answer cache: nothing is served after the data changed."""
import asyncio
import json
import unittest
from unittest import mock

from mi import api, cache, core

CALLS = {"n": 0}


def request(method: str, path: str, query: str = "") -> dict:
    """One request straight into the app (no server, and no startup, so the real database is not opened)."""
    sent = []
    body = iter([{"type": "http.request", "body": b"", "more_body": False}])

    async def receive():
        message = next(body, None)
        if message is None:
            await asyncio.Event().wait()  # the caller stays connected
        return message

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http", "path": path,
             "raw_path": path.encode(), "query_string": query.encode(), "root_path": "", "headers": [], "client": ("127.0.0.1", 1), "server": ("test", 80)}
    asyncio.run(api.app(scope, receive, send))
    return json.loads(b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body"))


@core.app.get("/api/test-cache-probe")
def _probe(x: str = ""):
    CALLS["n"] += 1
    return {"n": CALLS["n"], "x": x, "part": cache.memo("test-part", (x,), lambda: CALLS["n"])}


@core.app.post("/api/test-cache-edit")
def _edit():
    return {}


class CacheTests(unittest.TestCase):
    def setUp(self):
        cache._ANSWERS.clear()
        cache._PARTS.clear()
        CALLS["n"] = 0
        # the dashboard's catch-all page may be mounted before these test routes; keep them first
        routes = core.app.router.routes
        for r in [r for r in routes if getattr(r, "path", "").startswith("/api/test-cache")]:
            routes.remove(r)
            routes.insert(0, r)

    def get(self, x=""):
        return request("GET", "/api/test-cache-probe", f"x={x}")["n"]

    def test_repeat_is_served_from_the_cache(self):
        self.assertEqual([self.get(), self.get()], [1, 1])
        self.assertEqual(self.get("other"), 2)

    def test_an_edit_forgets_everything(self):
        self.get()
        request("POST", "/api/test-cache-edit")
        self.assertEqual(self.get(), 2)

    def test_a_finished_job_forgets_everything(self):
        self.get()
        with mock.patch.dict(core.JOB, {"finished": "2000-01-01T00:00:00"}):
            self.assertEqual(self.get(), 2)

    def test_nothing_is_kept_while_a_job_runs(self):
        with mock.patch.dict(core.JOB, {"running": True}):
            self.assertEqual([self.get(), self.get()], [1, 2])

    def test_outside_a_request_a_part_is_always_worked_out(self):
        values = iter([1, 2])
        self.assertEqual([cache.memo("p", (), lambda: next(values)), cache.memo("p", (), lambda: next(values))], [1, 2])


if __name__ == "__main__":
    unittest.main()
