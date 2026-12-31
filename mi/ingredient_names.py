"""Turns the product sheet's ingredient text into clean, comparable ingredient names.

The same ingredient is written many ways ("Aqua", "Water (Solvent)", "Water / Aqua / Eau"). Each name gets a `key`; names with the same key
are one ingredient. Common synonyms are listed below; anything else can be merged by hand on the Ingredient Intelligence page.
"""
import re

# canonical name -> other names for the same thing (all compared as keys: letters and digits only)
SYNONYMS = {
    "Water": ["aqua", "eau", "purified water", "deionized water", "deionised water", "demineralized water", "demineralised water", "distilled water", "di water"],
    "Fragrance": ["parfum", "perfume", "ifra certified fragrance", "fragrance parfum"],
    "Glycerin": ["glycerine", "glycerol", "vegetable glycerin"],
    "Niacinamide": ["vitamin b3", "nicotinamide"],
    "Panthenol": ["d panthenol", "dl panthenol", "vitamin b5", "provitamin b5", "pro vitamin b5"],
    "Tocopherol": ["vitamin e"],
    "Tocopheryl Acetate": ["vitamin e acetate"],
    "Ascorbic Acid": ["vitamin c", "l ascorbic acid"],
    "Beeswax": ["cera alba", "cera flava"],
    "Carnauba Wax": ["copernicia cerifera cera", "copernicia cerifera wax"],
    "Castor Seed Oil": ["ricinus communis seed oil", "castor oil"],
    "Shea Butter": ["butyrospermum parkii butter", "butyrospermum parkii"],
    "Jojoba Seed Oil": ["simmondsia chinensis seed oil", "jojoba oil"],
    "Butylene Glycol": ["13 butylene glycol", "butylene glycol 13"],
    "Alcohol Denat": ["denatured alcohol", "sd alcohol"],
    "Zinc Oxide": [],
    "Titanium Dioxide": ["ci 77891"],
}
# A bracket holding only one of these says what the ingredient does, not what it is
FUNCTIONS = re.compile(r"solvent|humectant|emollient|emulsif|preservative|surfactant|conditioning|thicken|chelat|buffer|adjust|antioxidant|stabili|"
                       r"viscosity|cleansing|film[ -]?form|colou?rant|uv filter|sunscreen|soothing|active|opacif|binder|absorbent|agent", re.I)
# A segment that is a sentence about the product, not an ingredient
PROSE = re.compile(r"\b(helps?|provides?|keeps?|makes?|your|for a|that|which|enriched|formulated|infused with|known for)\b", re.I)


def plain(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


_ALIASES = {plain(alias): name for name, aliases in SYNONYMS.items() for alias in [name, *aliases]}


def split(text: str | None) -> list[str]:
    """The names in one ingredient field, in order. Commas inside brackets or between digits (1,2-Hexanediol) do not split."""
    if not text:
        return []
    text = re.sub(r"<[^>]*>", " ", str(text))
    text = re.sub(r"\(\s*and\s*\)|\band\)\s*", ",", text, flags=re.I)
    text = re.sub(r"\.?\s*(may contain|\+/-|\[\+/-\])\s*:?", ",", text, flags=re.I)
    text = re.sub(r"(^|\n|\.\s)[^,;:\n.]{0,60}(\([^)]*\))?\s*:\s+(?=[A-Z])", r"\1", text)  # "Niacinamide Face Wash: Aqua, ..."
    out, depth, cur = [], 0, []
    for i, ch in enumerate(text):
        if ch in "([":
            depth += 1
        elif ch in ")]":
            depth = max(0, depth - 1)
        between_digits = ch == "," and 0 < i < len(text) - 1 and text[i - 1].isdigit() and text[i + 1].isdigit()
        if ch in ",;|\n•" and depth == 0 and not between_digits:
            out.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    out.append("".join(cur))
    names = []
    for part in out:
        both = re.split(r"\s+&\s+", part)
        for name in (both if len(both) == 2 and min(map(len, both)) > 6 and "(" not in part else [part]):
            name = re.sub(r"\s+", " ", name).strip(" .*-–:[]")
            if 1 < len(name) <= 90 and re.search(r"[A-Za-z]", name) and not (len(name) > 40 and PROSE.search(name)):
                names.append(name)
    return names


def display(name: str) -> str:
    """The name without percentages and without a bracket that only says what it does."""
    name = re.sub(r"\(?\s*\d+(\.\d+)?\s*%\s*\)?", " ", name)
    name = re.sub(r"\(([^()]*)\)\s*$", lambda m: "" if FUNCTIONS.search(m.group(1)) else m.group(0), name.strip())
    return re.sub(r"\s+", " ", name).strip(" .*-–:") or ""


def canonical(name: str, merges: dict | None = None) -> tuple[str, str]:
    """(key, name to show) for one raw name. `merges` are the hand-made ones: key -> name."""
    shown = display(name)
    bare = re.sub(r"\s+", " ", re.sub(r"\([^()]*\)|\[[^\]]*\]", " ", shown)).strip() or shown
    parts = [p.strip() for p in re.split(r"\s*/\s*", bare) if p.strip()]
    found = next((_ALIASES[plain(p)] for p in parts if plain(p) in _ALIASES), None) if len(parts) > 1 and " / " in bare else None
    if len(parts) > 1 and len({plain(p) for p in parts}) == 1:
        bare = parts[0]
    if len(parts) > 1 and all(_ALIASES.get(plain(p)) for p in parts) and len({_ALIASES[plain(p)] for p in parts}) == 1:
        found = _ALIASES[plain(parts[0])]
    found = found or _ALIASES.get(plain(bare))
    key, label = (plain(found), found) if found else (plain(bare), bare)
    seen = set()
    while merges and key in merges and key not in seen:  # a merge into a name that was itself merged
        seen.add(key)
        label = merges[key]
        key = plain(label)
    return key, label


# Which filter an ingredient falls under: the website's rule (ProductPdpGuide.jsx ingredientGroup) applied to the workbook's description
def group_from_role(role: str) -> str:
    if re.search(r"can (irritate|sensitize)|may (strip|irritate)", role, re.I):
        return "Watch-outs"
    if re.search(r"formulation-stabilizing", role, re.I):
        return "Base"
    if re.search(r"sooth|calm|humectant|emollient|hydrat", role, re.I):
        return "Soothers"
    return "Key actives"


# For ingredients the workbook does not describe
_BY_NAME = [
    ("Watch-outs", r"^fragrance$|alcohol denat|limonene|linalool|citronellol|geraniol|citral|eugenol|coumarin|essential oil|peel oil|menthol|sodium (laureth|lauryl) sulfate"),
    ("Key actives", r"niacinamide|retin(ol|al|yl|oid)|salicylic|glycolic|lactic acid|mandelic|azelaic|ascorb|arbutin|tranexamic|kojic|peptide|bakuchiol|"
                    r"benzoyl|zinc oxide|titanium dioxide|avobenzone|methoxycinnamate|octocrylene|uvinul|tinosorb|caffeine|adenosine|snail|gluconolactone"),
    ("Soothers", r"panthenol|allantoin|centella|madecass|asiaticoside|hyaluron|ceramide|squalane|aloe|glycerin|betaine|urea|oat|bisabolol|trehalose|"
                 r"tocopher|butter|seed oil|fruit oil|jojoba"),
]


def group_from_name(name: str) -> str:
    return next((group for group, pattern in _BY_NAME if re.search(pattern, name, re.I)), "Base")
