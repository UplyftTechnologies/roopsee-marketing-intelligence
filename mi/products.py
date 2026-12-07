"""Product catalogue and single-item offer estimates for Marketing Intelligence."""
import re
from decimal import Decimal, ROUND_HALF_UP
from math import isfinite

from .core import app
from .prices import price_catalogue


# Keep in step with the discount simulator (roopsee/skinmeta .../admin/discountSimulator.html) and checkout (checkoutPricing.js).
# One cart coupon per order. minimum is inclusive, maximum exclusive; a flat coupon takes a fixed amount off the selling price.
CART_COUPONS = {
    "NEW15": {"audience": "New customers, once per customer", "minimum": 299, "percent": 15},
    "GLO10": {"audience": "Returning customers", "minimum": 299.01, "maximum": 998, "percent": 10},
    "FLAT150": {"audience": "Returning customers", "minimum": 999, "maximum": 1499, "flat": 150},
    "FLAT300": {"audience": "Returning customers", "minimum": 1499, "maximum": 1999, "flat": 300},
    "FLAT500": {"audience": "Returning customers", "minimum": 1999, "flat": 500},
}
APP_COUPON = {"code": "APP10", "audience": "First app order, new customers", "percent": 10, "minimum": 299}
FEES = {"delivery": 25, "platform": 15, "below": 299}  # charged when the amount after the coupon is under `below` (never with GLO10)
ONLINE_PERCENT = 5
OFFER_RULES = {
    "effective_date": "2026-12-03",
    "online_percent": ONLINE_PERCENT,
    "app_percent": APP_COUPON["percent"],
    "app_minimum": APP_COUPON["minimum"],
    "fees": FEES,
    "coupons": [*({"code": code, **rule} for code, rule in CART_COUPONS.items()), APP_COUPON],
}
OFFER_KEYS = [*(code.lower() for code in CART_COUPONS), "fees", "online", "app"]  # what a caller can switch on in checkout_price()
TEST_PRODUCT_ID = "RS/T/TE/ROOP/1/01"


def _paise(value: float | None) -> int | None:
    if value is None or not isfinite(value) or value <= 0:
        return None
    return int(Decimal(str(value)).scaleb(2).to_integral_value(rounding=ROUND_HALF_UP)) or None


def _percent_discount(paise: int, percent: int) -> int:
    # Round the discount half-up to a whole rupee.
    return ((paise * percent + 5000) // 10000) * 100


def checkout_price(selling: int, offers: set) -> dict:
    """What a single unit costs, in paise, after the chosen offers, taken in the simulator's order: the best cart coupon among the chosen
    ones (one per order), the delivery and platform fees, pay online on that, then the app discount on what is left."""
    coupon, discount = None, 0
    for code, rule in CART_COUPONS.items():
        if code.lower() not in offers or selling < _paise(rule["minimum"]) or ("maximum" in rule and selling >= rule["maximum"] * 100):
            continue
        amount = min(rule["flat"] * 100 if "flat" in rule else _percent_discount(selling, rule["percent"]), selling)
        if amount > discount:
            coupon, discount = code, amount
    after = selling - discount
    fees = (FEES["delivery"] + FEES["platform"]) * 100 if "fees" in offers and after < FEES["below"] * 100 and coupon != "GLO10" else 0
    online = _percent_discount(after + fees, ONLINE_PERCENT) if "online" in offers else 0
    app = _percent_discount(after + fees - online, APP_COUPON["percent"]) if "app" in offers and selling >= APP_COUPON["minimum"] * 100 else 0
    return {"coupon": coupon, "coupon_discount": discount, "fees": fees, "online": online, "app": app, "final": after + fees - online - app}


def offer_prices(mrp: float | None, selling_price: float | None) -> dict:
    mrp_paise, selling = _paise(mrp), _paise(selling_price)
    prices = {
        "mrp": mrp_paise / 100 if mrp_paise is not None else None,
        "selling_price": selling / 100 if selling is not None else None,
        "off_mrp": (mrp_paise - selling) / mrp_paise if mrp_paise is not None and selling is not None else None,
        "new15_eligible": None,
        "new15_price": None,
        "pay_online_price": None,
        "app_price": None,
        "coupon_discounts": {},
    }
    if selling is None:
        return prices

    # Every cart coupon this price qualifies for, shown on its own
    discounts = {code: checkout_price(selling, {code.lower()})["coupon_discount"] for code in CART_COUPONS}
    discounts = {code: amount for code, amount in discounts.items() if amount}
    eligible = "NEW15" in discounts
    base = {"new15"} if eligible else set()  # the headline prices are for a new customer: NEW15 when the price allows it; no fees
    full = checkout_price(selling, {*base, "online", "app"})
    discounts[APP_COUPON["code"]] = full["app"]
    if not full["app"]:
        del discounts[APP_COUPON["code"]]
    prices.update(
        new15_eligible=eligible,
        new15_price=checkout_price(selling, base)["final"] / 100 if eligible else None,
        pay_online_price=checkout_price(selling, {*base, "online"})["final"] / 100,
        app_price=full["final"] / 100,
        coupon_discounts={code: amount / 100 for code, amount in discounts.items()},
    )
    return prices


def _image_url(images: str | None) -> str | None:
    urls = re.split(r"\s*\|\s*|[,\s]+(?=https?://)", (images or "").strip())
    return next((url for url in urls if url.startswith(("https://", "http://"))), None)


@app.get("/api/products")
def products_catalogue():
    rows = []
    for product in price_catalogue():
        product_id = product["product_id"].strip()
        if not product_id or product_id == TEST_PRODUCT_ID:
            continue
        rows.append({
            "product_id": product_id,
            "name": product["name"],
            "brand": product["brand"],
            "category": product["category"],
            "type": product["type"],
            "size": product["size"],
            "image": _image_url(product["image"]),
            **offer_prices(product["mrp"], product["price"]),
        })
    return {"rules": OFFER_RULES, "rows": rows}
