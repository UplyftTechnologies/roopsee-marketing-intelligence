"""Read the text printed in product pictures (RapidOCR, runs on this computer).    python -m mi.image_text [--limit N] [--redo]

The text is saved in data/images.sqlite and searched on Ingredient Intelligence > Images & text.
"""
import io
import logging
import threading

import numpy as np

from . import image_store

_ENGINE = None
_LOCK = threading.Lock()  # one picture is read at a time (the engine already uses several processor cores)
MIN_CONFIDENCE = 0.6


def engine():
    global _ENGINE
    if _ENGINE is None:
        from rapidocr import RapidOCR
        logging.getLogger("RapidOCR").setLevel(logging.WARNING)
        _ENGINE = RapidOCR()
    return _ENGINE


def read(data: bytes) -> dict:
    from PIL import Image  # optional library (requirements-ocr.txt)

    with Image.open(io.BytesIO(data)) as im:
        im = im.convert("RGBA")
        im = Image.alpha_composite(Image.new("RGBA", im.size, (255, 255, 255, 255)), im).convert("RGB")
        im.thumbnail((1600, 1600))
        pixels = np.asarray(im)[:, :, ::-1]  # the engine expects blue-green-red
    with _LOCK:
        found = engine()(pixels)
    lines = [(t.strip(), float(s)) for t, s in zip(found.txts or [], found.scores or []) if s >= MIN_CONFIDENCE and t.strip()]
    return {"text": "\n".join(t for t, _ in lines), "confidence": round(sum(s for _, s in lines) / len(lines), 3) if lines else None}


def work(url: str, fetch) -> dict:
    return {"note": None, **read(fetch(url))}


def main() -> None:
    args = image_store.arguments("Read the text in product pictures.")
    engine()  # load the model before any picture is fetched, so a failure is one clear error
    image_store.run("text", "texts", work, limit=args.limit, redo=args.redo)


if __name__ == "__main__":
    main()
