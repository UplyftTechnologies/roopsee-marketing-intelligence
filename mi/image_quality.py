"""Find low quality product pictures.    python -m mi.image_quality [--limit N] [--redo]

Each picture is measured once; the limits below turn the measurements into flags when they are read, so changing a limit needs no new run.
"""
import io

import numpy as np

from . import image_store

MIN_SIDE = 500       # pixels: the shorter side; the website's gallery is about this wide
BLURRY = 60.0        # sharpness (variance of the Laplacian over the product area) below this
ODD_SHAPE = 1.8      # longer side / shorter side above this
SMALL_PRODUCT = 0.12  # the product covers less of the frame than this (mostly empty background)
HEAVY_COMPRESSION = 0.035  # bytes per pixel below this AND not sharp
DUPLICATE_GAP = 3.0  # average difference (0-255) between two pictures' tiny copies: this close within one product = the same picture

FLAG_LABELS = {
    "broken": "Broken link", "low_resolution": "Low resolution", "blurry": "Blurry", "odd_shape": "Odd shape",
    "small_product": "Product tiny in frame", "compressed": "Over-compressed", "duplicate": "Duplicate",
}


def measure(data: bytes) -> dict:
    import cv2  # optional libraries (requirements-ocr.txt): the dashboard must start without them
    from PIL import Image

    with Image.open(io.BytesIO(data)) as im:
        width, height = im.size
        if im.mode in ("RGBA", "LA", "P"):  # see-through parts are shown on white
            im = im.convert("RGBA")
            im = Image.alpha_composite(Image.new("RGBA", im.size, (255, 255, 255, 255)), im)
        gray = np.asarray(im.convert("L"))
    scale = 800 / max(gray.shape)
    if scale < 1:
        gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    # where the picture differs from its corner colour = the product; sharpness of a plain background says nothing
    corner = int(np.median([gray[0, 0], gray[0, -1], gray[-1, 0], gray[-1, -1]]))
    ys, xs = np.where(np.abs(gray.astype(int) - corner) > 18)
    box = gray[ys.min():ys.max() + 1, xs.min():xs.max() + 1] if len(ys) > 50 else gray
    thumb = cv2.resize(gray, (16, 16), interpolation=cv2.INTER_AREA)
    return {
        "width": width, "height": height, "bytes": len(data),
        "sharpness": float(cv2.Laplacian(box, cv2.CV_64F).var()),
        "fill": float(box.shape[0] * box.shape[1] / (gray.shape[0] * gray.shape[1])),
        "phash": thumb.tobytes().hex(),  # a tiny grey copy, to spot the same picture twice
    }


def flags(row: dict) -> list[str]:
    """What is wrong with one measured picture (duplicates are found per product, not here)."""
    if row.get("status") == "broken":
        return ["broken"]
    if row.get("status") != "ok":
        return []
    w, h = row["width"], row["height"]
    out = []
    if min(w, h) < MIN_SIDE:
        out.append("low_resolution")
    if row["sharpness"] < BLURRY:
        out.append("blurry")
    if max(w, h) / max(1, min(w, h)) > ODD_SHAPE:
        out.append("odd_shape")
    if row["fill"] < SMALL_PRODUCT:
        out.append("small_product")
    if row["bytes"] / (w * h) < HEAVY_COMPRESSION and row["sharpness"] < BLURRY * 2:
        out.append("compressed")
    return out


def same_picture(a: str, b: str) -> bool:
    x, y = (np.frombuffer(bytes.fromhex(v), np.uint8).astype(int) for v in (a, b))
    return x.shape == y.shape and float(np.abs(x - y).mean()) <= DUPLICATE_GAP


def work(url: str, fetch) -> dict:
    return {"note": None, **measure(fetch(url))}


def main() -> None:
    args = image_store.arguments("Find low quality product pictures.")
    image_store.run("quality", "quality", work, limit=args.limit, redo=args.redo)


if __name__ == "__main__":
    main()
