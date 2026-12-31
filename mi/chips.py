"""The product page's chips and the text a shopper sees on tapping one, from the PDP catalog workbook.

chip_reason() is a copy of chipReason() in the website's frontend/src/pages/productpage/pdpContent.js.
Keep the two in step: tests/test_ingredients.py compares them.
"""
import io
import re

import openpyxl

from .config import ROOT

# column here -> column header in the workbook (same list as the website's backend/scripts/buildPdpContentSql.py)
COLUMNS = {
    "concerns": "Concern", "texture": "Formulation & Texture", "key_metric": "pH / Key Metric Badge",
    "ideal_for": "Ideal For (Green Chips)", "use_with_caution": "Use With Caution (Amber Chips)", "skip_if": "Skip If (Red Chips)",
    "age_group": "Recommended Age Group", "chip_explanations": "Chip Explanations (Tap-to-Explain)", "red_flags": "Red Flags & Honest Warnings",
    "pregnancy_safety": "Pregnancy & Breastfeeding Safe", "fragrance_status": "Fragrance / Essential Oil Status", "buy_if": "Who Should Buy (Bullets)",
    "skip_reasons": "Who Should Skip (Bullets)", "ingredient_decoder": "Ingredient Decoder (Key Actives & Roles)", "time_of_use": "Time of Use",
    "beginner_routine": "Beginner Routine Protocol", "experienced_routine": "Experienced Routine Protocol", "pairs_well_with": "Pairs Well With",
    "avoid_pairing_with": "Avoid Pairing With", "results_timeline": "Results Timeline",
}
WORKBOOK = ROOT.parent.parent / "roopsee" / "skinmeta" / "Roopsee_PDP_Catalog_Enriched checked.xlsx"  # present on a machine that has both projects


def read_workbook(data: bytes) -> list[dict]:
    """One dict per product. Raises ValueError when the file is not the PDP catalog."""
    book = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    if "PDP_Catalog" not in book.sheetnames:
        raise ValueError("The workbook has no sheet called PDP_Catalog")
    rows = book["PDP_Catalog"].iter_rows(values_only=True)
    header = list(next(rows, []))
    missing = [h for h in ["UID", *COLUMNS.values()] if h not in header]
    if missing:
        raise ValueError(f"The sheet is missing these columns: {', '.join(missing[:4])}")
    out = {}
    for row in rows:
        record = dict(zip(header, row))
        uid = str(record.get("UID") or "").strip()
        if uid:
            out[uid] = {"product_id": uid, **{c: str(record.get(h) if record.get(h) is not None else "").strip() for c, h in COLUMNS.items()}}
    return list(out.values())


def _split(value, separator: str) -> list[str]:
    return [p.strip() for p in str(value or "").split(separator) if p.strip()]


def pipe_list(value) -> list[str]:
    return _split(value, "|")


def chip_list(value) -> list[str]:
    return _split(value, ";")


def chip_reasons(value) -> dict:
    out = {}
    for part in pipe_list(value):
        at = part.find(":")
        if at >= 0:
            out[part[:at].strip().lower()] = part[at + 1:].strip()
    return out


def decode_ingredients(value) -> list[dict]:
    out = []
    for part in pipe_list(value):
        m = re.match(r"^(.*?)\s*\((.*)\)$", part)
        out.append({"name": m.group(1), "role": m.group(2)} if m else {"name": part, "role": ""})
    return out


def _rx(pattern: str):
    return re.compile(pattern, re.I | re.A)  # re.A: \b means the same as in the website's JavaScript


_TOPICS = [(_rx(a), _rx(b)) for a, b in [
    (r"fragrance|essential oil|botanical", r"fragrance|essential oil|botanical"),
    (r"sensitive|reactive|rosacea|irritat|barrier|eczema", r"sensitive|reactive|irritat|sting|barrier|patch test"),
    (r"dry|flaky|dehydrat", r"dry|stripping|flaky"),
    (r"pregnan|nursing", r"pregnan|breastfeed"),
    (r"retinoid|beginner|first-time", r"patch test|purging|retin|ramp"),
    (r"eye", r"eye|lash"),
    (r"tone|cast|clear gel", r"cast|tint|skin tones"),
]]
_CONCERNS = [(_rx(a), _rx(b)) for a, b in [
    (r"dark spot", r"dark spot|pigment|tone|bright|marks|tan\b"),
    (r"dehydrat|dull", r"hydrat|moist|humectant|radiance|glow|bright"),
    (r"wrinkle|fine line", r"line|firm|elastic|collagen|aging"),
    (r"pore", r"pore|sebum|oil"),
    (r"acne", r"acne|blemish|breakout|sebum"),
]]


def chip_reason(content: dict, item: str, kind: str) -> str:
    own = chip_reasons(content.get("chip_explanations")).get(item.lower())
    if own:
        return own
    flags = pipe_list(content.get("red_flags"))

    def flag_for(text):
        topic = next((t for t in _TOPICS if t[0].search(text)), None)
        return next((f for f in flags if topic[1].search(f)), "") if topic else ""

    def also(text):
        flag = flag_for(text)
        return f" {flag}." if flag else ""

    if kind == "good":
        return f"This product is listed as suitable for {item}."
    if kind == "caution":
        return f"Use with care if this is you.{also(item)}"
    if kind == "skip":
        return f"Better to skip this product if this is you.{also(item)}"
    if kind == "concern":
        match = next((b for a, b in _CONCERNS if a.search(item)), None)
        helpers = [i["name"] for i in decode_ingredients(content.get("ingredient_decoder"))
                   if match and match.search(i["role"]) and not re.search(r"formulation-stabilizing", i["role"], re.I)][:3]
        return f"Ingredients here that work on this: {', '.join(helpers)}." if helpers else "One of the concerns this product is meant for."
    if kind == "metric":
        texture = f" Texture: {content['texture']}." if content.get("texture") else ""
        return f"Key fact about this formula: {item}.{texture}"
    if kind == "time":
        return content.get("beginner_routine") or f"When to use it: {item}."
    if kind == "age":
        return f"Recommended age group for this product: {item}."
    if kind == "fragrance":
        return flag_for("fragrance") or f"Fragrance status of this product: {item}."
    if kind == "pregnancy":
        first = flag_for("pregnancy") or f'Marked "{content.get("pregnancy_safety")}" in our product data'
        return f"{first}. Check with your doctor before use if you are pregnant or breastfeeding."
    return ""


def page_chips(content: dict) -> list[dict]:
    """The tappable chips in the order and groups the product page shows them (ProductPdpGuide.jsx SkinFit)."""
    def chips(items, kind, tone="plain", prefix="", suffix=""):
        return [{"label": f"{prefix}{i}{suffix}", "item": i, "tone": tone, "why": chip_reason(content, i, kind)} for i in items]

    pregnancy = content.get("pregnancy_safety") or ""
    one = lambda field: [content[field]] if content.get(field) else []  # noqa: E731
    groups = [
        ("Skin types", [*chips(chip_list(content.get("ideal_for")), "good", "good", "✓ ", " · Ideal"),
                        *chips(chip_list(content.get("use_with_caution")), "caution", "warn", "⚠ ", " · Caution"),
                        *chips(chip_list(content.get("skip_if")), "skip", "bad", "✕ ", " · Skip")]),
        ("Target concerns", chips(chip_list(str(content.get("concerns") or "").replace(",", ";")), "concern")),
        ("Age suitability", chips(one("age_group"), "age")),
        ("Formula & safety", [*chips(pipe_list(content.get("key_metric")), "metric"), *chips(one("time_of_use"), "time"),
                              *chips(one("fragrance_status"), "fragrance"),
                              *chips(one("pregnancy_safety"), "pregnancy",
                                     "good" if pregnancy == "Safe" else "bad" if pregnancy.startswith("Avoid") else "warn", "Pregnancy: ")]),
    ]
    return [{"group": name, "chips": items} for name, items in groups if items]
