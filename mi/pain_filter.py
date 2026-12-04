"""The visits behind one number on the Pain points tab, for the Sessions tab. Clicking a pain point sends one of these as JSON:

  {"kind": "reason", "stage": "login", "key": "wrong_otp"}    stuck at that stage and hit that problem ("Why they got stuck", "Signs of struggle")
  {"kind": "stage", "stage": "payment"}                       stuck at that stage
  {"kind": "hit"}                                             hit a problem
  {"kind": "left"}                                            left without ordering, a problem unsolved
  {"kind": "last", "key": "payment_cancelled"}                ... where that was the last problem they had not got past
  {"kind": "spike", "key": "api_failed", "hour": "..."}       hit that problem in that hour
  {"kind": "failure", "field": "reason" | "step", "value": "payment error"}   a failed payment attempt with that reason / step
  {"kind": "method", "value": "Cash on delivery"}             stuck at payment with that method
  {"kind": "pincode", "value": "400001"}                      asked for a pincode we do not deliver to
  {"kind": "stock", "value": "<product>"}                     saw or tried to add that product while out of stock
  {"kind": "slow", "value": "<page>"}                         had that page slow to show
  {"kind": "day", "measure": "left_with_problem" | "with_problem" | <stage>, "day": "2026-11-30"}   one bar of the daily chart

Each condition counts exactly what mi/pain.py counts, so the number clicked is the number of visits listed (with the same dates, channel and
hidden-traffic setting). Conditions are written over the sessions table as `s`; values only ever reach the database as parameters.
"""
import json
from datetime import date, datetime

from fastapi import HTTPException

from . import pain_defs as P
from .core import q

METHODS = {"Not recorded": "coalesce(pv.pay_method, '') = ''", "Cash on delivery": "pv.pay_method = 'cod'", "Online (Razorpay)": "coalesce(pv.pay_method, '') NOT IN ('', 'cod')"}
FIELDS = {"reason": "reason", "step": "step"}
SLOW_PAGE = "CASE WHEN pe.page_type = 'product' THEN '/products/(a product page)' ELSE coalesce(pe.path, 'unknown') END"
# the words the Pain points tab shows for a payment reason or step (see pain._clean)
CLEAN = "left(trim(regexp_replace(replace(coalesce(pe.{col}, ''), '_', ' '), '\\s+', ' ', 'g')), 80)"
NEEDS = {"reason": ("stage", "key"), "stage": ("stage",), "hit": (), "left": (), "last": ("key",), "spike": ("key", "hour"), "failure": ("field", "value"),
         "method": ("value",), "pincode": ("value",), "stock": ("value",), "slow": ("value",), "day": ("measure", "day")}


def parse(raw: str | None) -> dict | None:
    if not raw:
        return None
    try:
        spec = json.loads(raw)
        kind = spec["kind"]
        need = NEEDS[kind]
        out = {"kind": kind, **{k: str(spec[k]) for k in need}}
        if "stage" in need:
            assert out["stage"] in P.STAGE_LABEL
        if "key" in need:
            assert out["key"] in P.PROBLEM_LABEL
        if kind == "failure":
            assert out["field"] in FIELDS
        if kind == "method":
            assert out["value"] in METHODS
        if kind == "spike":
            datetime.fromisoformat(out["hour"])
        if kind == "day":
            date.fromisoformat(out["day"])
            assert out["measure"] in ("left_with_problem", "with_problem", *P.STAGE_LABEL)
    except (ValueError, KeyError, TypeError, AssertionError):
        raise HTTPException(400, "unknown pain point filter")
    return out


def have() -> bool:
    return bool(q("SELECT 1 FROM information_schema.tables WHERE table_name = 'pain_sessions'"))


def _in(sub: str) -> str:
    return f"s.session_id IN ({sub})"


def _session(condition: str) -> str:
    return _in(f"SELECT ps.session_id FROM pain_sessions ps WHERE {condition}")


def condition(spec: dict) -> tuple[str, list]:
    if not have():
        return "FALSE", []
    kind = spec["kind"]
    known = _session("TRUE")  # the Pain points numbers only ever count visits the rebuild has looked at
    if kind == "reason":
        return _in("SELECT pe.session_id FROM pain_events pe JOIN pain_visits pv ON pv.session_id = pe.session_id AND pv.stage = pe.stage AND pv.stuck "
                   "WHERE pe.stage = ? AND pe.problem_key = ?") + " AND " + known, [spec["stage"], spec["key"]]
    if kind == "stage":
        extra = " AND NOT ps.ordered" if spec["stage"] == "speed" else ""  # the speed card counts the visits without an order
        return _in(f"SELECT pv.session_id FROM pain_visits pv JOIN pain_sessions ps ON ps.session_id = pv.session_id WHERE pv.stage = ? AND pv.stuck{extra}"), [spec["stage"]]
    if kind == "hit":
        return _session("ps.with_problem"), []
    if kind == "left":
        return _session("ps.left_with_problem"), []
    if kind == "last":
        return _session("NOT ps.ordered AND ps.last_key = ?"), [spec["key"]]
    if kind == "spike":
        return _in("SELECT pe.session_id FROM pain_events pe WHERE pe.is_hard AND pe.problem_key = ? AND date_trunc('hour', pe.ts) = CAST(? AS TIMESTAMPTZ)"), [spec["key"], spec["hour"]]
    if kind == "failure":
        return _in(f"SELECT pe.session_id FROM pain_events pe WHERE pe.problem_key = 'payment_failed' AND {CLEAN.format(col=FIELDS[spec['field']])} = ?"), [spec["value"]]
    if kind == "method":
        return _in(f"SELECT pv.session_id FROM pain_visits pv WHERE pv.stage = 'payment' AND pv.stuck AND {METHODS[spec['value']]}") + " AND " + known, []
    if kind == "pincode":
        return _in("SELECT n.session_id FROM pain_notserved n WHERE n.pincode = ?") + " AND " + known, [spec["value"]]
    if kind == "stock":
        return _in("SELECT n.session_id FROM pain_stock n WHERE n.name = ?") + " AND " + known, [spec["value"]]
    if kind == "slow":
        return _in(f"SELECT pe.session_id FROM pain_events pe WHERE pe.problem_key = 'slow_page_load' AND {SLOW_PAGE} = ?") + " AND " + known, [spec["value"]]
    measure = spec["measure"]
    if measure in P.STAGE_LABEL:
        inner = _in("SELECT pv.session_id FROM pain_visits pv JOIN pain_sessions ps ON ps.session_id = pv.session_id WHERE pv.stage = ? AND pv.stuck")
        return f"s.date_ist = CAST(? AS DATE) AND {inner}", [spec["day"], measure]
    return f"s.date_ist = CAST(? AS DATE) AND {_session('ps.' + measure)}", [spec["day"]]


def title(spec: dict) -> str:
    kind = spec["kind"]
    if kind in ("reason", "last", "spike"):
        name = P.PROBLEM_LABEL[spec["key"]]
        if kind == "last":
            return f"Left after: {name}"
        if kind == "spike":
            return f"{name} · {datetime.fromisoformat(spec['hour']):%d %b, %I %p}"
        return f"{P.STAGE_LABEL[spec['stage']][0]}: {name}"
    if kind == "stage":
        return P.STAGE_LABEL[spec["stage"]][1]
    if kind in ("hit", "left"):
        return "Hit a problem" if kind == "hit" else "Left with a problem unsolved"
    if kind == "failure":
        return f"Payment failed {'at' if spec['field'] == 'step' else 'because'}: {spec['value']}"
    if kind == "method":
        return f"Couldn't pay: {spec['value']}"
    if kind == "pincode":
        return f"Asked for pincode {spec['value']} (not delivered)"
    if kind == "stock":
        return f"Out of stock: {spec['value']}"
    if kind == "slow":
        return f"Slow page: {spec['value']}"
    measure = spec["measure"]
    name = P.STAGE_LABEL[measure][1] if measure in P.STAGE_LABEL else ("Left with a problem" if measure == "left_with_problem" else "Hit a problem")
    return f"{name} · {date.fromisoformat(spec['day']):%d %b}"


def what_went_wrong(spec: dict, session_ids: list[str]) -> dict:
    """For each listed visit, the problems it ran into that are what was clicked (the stage's or the problem's own; else every real problem), in order."""
    if not session_ids or not have():
        return {}
    kind = spec["kind"]
    if kind in ("pincode", "stock"):
        table, value = ("pain_notserved", "pincode") if kind == "pincode" else ("pain_stock", "name")
        word = "Not delivered" if kind == "pincode" else "Out of stock"
        rows = q(f"SELECT session_id, {value} AS v FROM {table} WHERE {value} = ? AND session_id IN (SELECT unnest(?::VARCHAR[]))", [spec["value"], session_ids])
        return {r["session_id"]: f"{word}: {r['v']}" for r in rows}
    cond, args = "pe.is_hard", []
    stage = spec.get("stage") or (spec.get("measure") if spec.get("measure") in P.STAGE_LABEL else None)
    if kind in ("reason", "spike", "last"):
        cond, args = "pe.problem_key = ?", [spec["key"]]
    elif kind in ("failure", "method"):
        cond = "pe.stage = 'payment'"
    elif kind == "slow":
        cond = "pe.problem_key = 'slow_page_load'"
    elif stage:
        cond, args = "pe.stage = ?", [stage]
    got: dict = {}
    for r in q(f"""SELECT pe.session_id, pe.label, pe.detail, pe.reason FROM pain_events pe WHERE {cond} AND pe.session_id IN (SELECT unnest(?::VARCHAR[])) ORDER BY pe.ts, pe.id""",
               [*args, session_ids]):
        detail = r["detail"] or (str(r["reason"]).replace("_", " ") if r["reason"] else None)
        got.setdefault(r["session_id"], []).append(f"{r['label']}{f' ({detail})' if detail else ''}")
    out = {}
    for sid, found in got.items():
        seen = {x: found.count(x) for x in dict.fromkeys(found)}
        out[sid] = " · ".join(f"{x}{f' ×{n}' if n > 1 else ''}" for x, n in list(seen.items())[:4])
    for sid in session_ids:
        out.setdefault(sid, "No error recorded: they just stopped")
    return out
