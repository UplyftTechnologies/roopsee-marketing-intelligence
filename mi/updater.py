"""The "Update" button: pull the newest code from GitHub (main), rebuild the dashboard and restart.

Nothing changes until someone presses the button. The pull is fast-forward only and is refused when this computer has code changes of its own.
When installing or building fails, the code goes back to the version it was on. The restart itself is done by run.py: the server exits with
RESTART and run.py starts it again (and goes back a version if the new one does not start).
"""
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid

from fastapi import HTTPException, Request

from . import core, prices
from .config import ROOT
from .core import app

BRANCH = "main"
RESTART = 42                      # the exit code run.py restarts on
BOOT = uuid.uuid4().hex           # changes with every start: the page reloads when it sees a new one
LOCKFILES = ("package-lock.json", "dashboard/package-lock.json")  # npm rewrites them by itself: never counted as someone's change
STATE = {"running": False, "step": "", "error": None, "message": ""}
_LOCK = threading.Lock()


def _run(args: list, cwd=None, timeout: int = 600) -> str:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}  # never wait for a password nobody can type
    try:
        r = subprocess.run(args, cwd=cwd or ROOT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    except FileNotFoundError:
        raise RuntimeError(f"{args[0]} is not installed on this computer") from None
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"{os.path.basename(str(args[0]))} took too long") from None
    if r.returncode:
        lines = (r.stderr or r.stdout).strip().splitlines()
        raise RuntimeError(" ".join(lines[-6:]) or f"failed with code {r.returncode}")
    return r.stdout.rstrip()  # not strip(): "git status" lines begin with a space


def _git(*args, **k) -> str:
    return _run(["git", *args], **k)


def _changed_here() -> list[str]:
    out = _git("status", "--porcelain", "--untracked-files=no")
    return [line[3:] for line in out.splitlines() if line[3:] not in LOCKFILES]


def _busy() -> str | None:
    if core.JOB["running"]:
        return "A data refresh is running. Update when it has finished."
    if prices.PRICE_JOB["running"]:
        return "A price refresh is running. Update when it has finished."
    return None


def status(check: bool = False) -> dict:
    out = {"boot": BOOT, **STATE, "supported": (ROOT / ".git").exists(), "version": None, "behind": 0, "blocked": None}
    if not out["supported"]:
        return out
    try:
        out["version"] = _git("rev-parse", "--short", "HEAD")
        if check and not STATE["running"]:
            _git("fetch", "--quiet", "origin", BRANCH, timeout=60)
            out["behind"] = int(_git("rev-list", "--count", f"HEAD..origin/{BRANCH}"))
            if _git("branch", "--show-current") != BRANCH:
                out["blocked"] = f"This computer is not on the {BRANCH} branch."
            elif changed := _changed_here():
                out["blocked"] = f"This computer has its own code changes ({', '.join(changed[:3])}{'…' if len(changed) > 3 else ''}), so it will not be overwritten."
            elif out["behind"] and int(_git("rev-list", "--count", f"origin/{BRANCH}..HEAD")):
                out["blocked"] = "This computer has commits that are not on GitHub."
    except RuntimeError as e:
        out["error"] = f"Could not check for updates: {e}"
    return out


def _build() -> None:
    """Install what the new code needs and build the dashboard, beside the running build so a failure leaves it as it was."""
    npm = shutil.which("npm")
    if not npm:
        raise RuntimeError("Node.js (npm) is not installed on this computer")
    dash = ROOT / "dashboard"
    new = dash / "dist.new"
    try:
        _run([npm, "run", "build", "--", "--outDir", "dist.new", "--emptyOutDir"], cwd=dash)
        shutil.copytree(new, dash / "dist", dirs_exist_ok=True)
    finally:
        shutil.rmtree(new, ignore_errors=True)


def _install(changed: set) -> None:
    if "requirements.txt" in changed:
        STATE["step"] = "Installing Python packages…"
        _run([sys.executable, "-m", "pip", "install", "-q", "--disable-pip-version-check", "-r", str(ROOT / "requirements.txt")])
    dash = ROOT / "dashboard"
    if changed & {"dashboard/package.json", "dashboard/package-lock.json"} or not (dash / "node_modules").exists():
        STATE["step"] = "Installing dashboard packages…"
        npm = shutil.which("npm")
        if not npm:
            raise RuntimeError("Node.js (npm) is not installed on this computer")
        _run([npm, "install", "--no-audit", "--no-fund", "--no-save"], cwd=dash)


def update() -> bool:
    """Pull, install and build. True when the new code is in place; on any failure the old code is put back and STATE says why."""
    before = None
    try:
        STATE.update(step="Pulling the newest code…", error=None, message="")
        for f in LOCKFILES:
            if (ROOT / f).exists():
                try:
                    _git("checkout", "--", f)
                except RuntimeError:
                    pass  # not a tracked file
        before = _git("rev-parse", "HEAD")
        _git("fetch", "--quiet", "origin", BRANCH, timeout=120)
        _git("merge", "--ff-only", f"origin/{BRANCH}")
        changed = set(_git("diff", "--name-only", before, "HEAD").splitlines())
        _install(changed)
        STATE["step"] = "Building the dashboard…"
        _build()
        (ROOT / "data").mkdir(exist_ok=True)
        (ROOT / "data" / "update_previous.txt").write_text(before, encoding="utf-8")  # run.py goes back to this if the new code will not start
        return True
    except Exception as e:  # shown on the page
        if before:
            try:
                _git("reset", "--hard", before)  # safe: the update only starts with no code changes of this computer's own
            except RuntimeError:
                pass
        STATE.update(step="", error=f"Update failed, still on the old version. {e}")
        return False


def _restart() -> None:
    while _busy():  # something was started while we were building: let it finish
        STATE["step"] = "Waiting for the running refresh to finish…"
        time.sleep(3)
    STATE["step"] = "Restarting…"
    time.sleep(2.5)  # long enough for the page to read that line
    with core.DB_LOCK:
        try:
            core.CON.close()
        finally:
            os._exit(RESTART)


def _work() -> None:
    try:
        if update():
            if os.environ.get("MI_SUPERVISED"):
                _restart()
            STATE.update(step="", message="Updated. Close the dashboard and start it again (python run.py) to finish.")
    finally:
        STATE["running"] = False


@app.get("/api/update")
def update_status(check: bool = False):
    return status(check)


@app.post("/api/update")
def update_start(request: Request):
    # only the dashboard on this computer: the header cannot be sent by another website without a CORS permission it does not have
    if request.url.hostname not in ("127.0.0.1", "localhost") or request.headers.get("x-mi-update") != "1":
        raise HTTPException(403, "Updates can only be started from the dashboard on this computer.")
    with _LOCK:
        if STATE["running"]:
            return {"started": True}
        now = status(check=True)
        why = (None if now["supported"] else "This copy is not a git clone, so it cannot update itself.") or _busy() or now["blocked"] or now["error"]
        if why:
            raise HTTPException(409, why)
        if not now["behind"]:
            raise HTTPException(409, "Already up to date.")
        STATE.update(running=True, step="Starting…", error=None, message="")
    threading.Thread(target=_work, daemon=True).start()
    return {"started": True}
