"""Offline checks for Ingredient Intelligence: ingredient names, chip text (compared with the website's own code) and picture flags."""
import importlib.util
import io
import json
import shutil
import subprocess
import unittest

from mi import chips, image_quality, image_store
from mi import ingredient_names as names
from mi.config import ROOT
from mi.ingredients import product_ingredients, section

WEBSITE = ROOT.parent.parent / "roopsee" / "skinmeta" / "frontend" / "src" / "pages" / "productpage" / "pdpContent.js"


class Names(unittest.TestCase):
    def key(self, text):
        return names.canonical(text)[0]

    def test_spellings_of_one_ingredient_share_a_key(self):
        for text in ("Aqua", "Water (Solvent)", "Aqua/Water", "Aqua / Water / Eau", "Purified Water"):
            self.assertEqual(self.key(text), "water", text)
        self.assertEqual(self.key("Coco-Glucoside"), self.key("Coco Glucoside"))
        self.assertEqual(self.key("2% Alpha-Arbutin"), self.key("Alpha Arbutin"))
        self.assertEqual(self.key("Parfum"), self.key("Fragrance"))

    def test_different_ingredients_stay_apart(self):
        self.assertNotEqual(self.key("PEG-10"), self.key("PEG-100"))
        self.assertNotEqual(self.key("Caprylic/Capric Triglyceride"), self.key("Caprylic Acid"))
        self.assertNotEqual(self.key("Rice Bran Water"), "water")

    def test_split_keeps_numbers_and_brackets_together(self):
        self.assertEqual(names.split("Face Wash: Aqua, 1,2-Hexanediol, Glycine Soja (Soybean, Seed) Oil; Glycerin. May contain: CI 77891"),
                         ["Aqua", "1,2-Hexanediol", "Glycine Soja (Soybean, Seed) Oil", "Glycerin", "CI 77891"])

    def test_merges_follow_a_chain(self):
        self.assertEqual(names.canonical("Aloe", {"aloe": "Aloe Juice", "aloejuice": "Aloe Vera"}), ("aloevera", "Aloe Vera"))

    def test_position_is_the_strongest_one(self):
        found = product_ingredients({"ingredients": "Aqua, Niacinamide 5%, Glycerin", "primary_ingredients": "Niacinamide", "secondary_ingredients": "Glycerin"}, None, {})
        self.assertEqual((found["niacinamide"]["position"], found["niacinamide"]["percent"], found["niacinamide"]["listed"]), ("primary", "5%", True))
        self.assertEqual(found["glycerin"]["position"], "secondary")
        self.assertEqual(found["water"]["position"], "full")


class Sections(unittest.TestCase):
    def test_category_and_type_decide_the_section(self):
        for category, kind, expected in [
            ("Face", "Serum", "Skincare"), ("Face", "Kit", "Skincare"), ("Face", "Foundation", "Makeup"), ("Face", "BB cream", "Makeup"),
            ("Body", "Body Wash", "Skincare"), ("Eye", "Eye Cream", "Skincare"), ("Eye", "Kajal", "Makeup"),
            ("Lip", "Lip mask", "Skincare"), ("Lip", "Lipstick", "Makeup"), ("Hair", "Shampoo", "Hair"), (None, None, "Skincare"),
        ]:
            self.assertEqual(section(category, kind), expected, (category, kind))


class Chips(unittest.TestCase):
    CONTENT = {"ideal_for": "Oily; Dry", "chip_explanations": "Oily: own words", "skip_if": "Sensitive skin", "red_flags": "Contains fragrance that may irritate",
               "pregnancy_safety": "Safe", "concerns": "Acne", "ingredient_decoder": "Salicylic Acid (clears acne) | Water (solvent)"}

    def test_reasons(self):
        self.assertEqual(chips.chip_reason(self.CONTENT, "Oily", "good"), "own words")
        self.assertIn("Contains fragrance", chips.chip_reason(self.CONTENT, "Sensitive skin", "skip"))
        self.assertEqual(chips.chip_reason(self.CONTENT, "Acne", "concern"), "Ingredients here that work on this: Salicylic Acid.")

    def test_same_text_as_the_website(self):
        if not (WEBSITE.exists() and chips.WORKBOOK.exists() and shutil.which("node")):
            self.skipTest("needs the website folder, the workbook and Node.js")
        cases = [(content, c["item"], kind) for content in [self.CONTENT, *chips.read_workbook(chips.WORKBOOK.read_bytes())]
                 for group in chips.page_chips(content) for c in group["chips"]
                 for kind in ("good", "caution", "skip", "concern", "metric", "time", "age", "fragrance", "pregnancy")]
        code = WEBSITE.read_text(encoding="utf-8")
        code = code[code.index("const split"):code.index("/** Product page content")].replace("export ", "")
        script = code + "\nconst cases = JSON.parse(require('fs').readFileSync(0,'utf8'));\nprocess.stdout.write(JSON.stringify(cases.map(c => chipReason(c[0], c[1], c[2]))))"
        out = subprocess.run(["node", "-e", script], input=json.dumps(cases).encode(), capture_output=True, check=True, timeout=120)
        for (content, item, kind), theirs in zip(cases, json.loads(out.stdout)):
            self.assertEqual(chips.chip_reason(content, item, kind), theirs, f"{content.get('product_id')} {kind} {item}")


def picture(size=(1000, 1000), blur=0):
    from PIL import Image, ImageDraw, ImageFilter

    im = Image.new("RGB", size, "white")
    draw = ImageDraw.Draw(im)
    for x in range(size[0] // 4, size[0] * 3 // 4, 12):
        draw.rectangle([x, size[1] // 4, x + 5, size[1] * 3 // 4], fill="black")
    if blur:
        im = im.filter(ImageFilter.GaussianBlur(blur))
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


@unittest.skipIf(image_store.install_hint("quality"), "needs the optional picture libraries (requirements-ocr.txt)")
class Pictures(unittest.TestCase):
    def flags(self, data):
        return image_quality.flags({"status": "ok", **image_quality.measure(data)})

    def test_flags(self):
        self.assertEqual(self.flags(picture()), [])
        self.assertIn("low_resolution", self.flags(picture((300, 300))))
        self.assertIn("blurry", self.flags(picture(blur=14)))
        self.assertIn("odd_shape", self.flags(picture((2000, 600))))
        self.assertEqual(image_quality.flags({"status": "broken"}), ["broken"])
        self.assertEqual(image_quality.flags({"status": "refused"}), [])

    def test_resized_copy_is_the_same_picture(self):
        a, b = image_quality.measure(picture())["phash"], image_quality.measure(picture((600, 600)))["phash"]
        self.assertTrue(image_quality.same_picture(a, b))

    def test_image_links(self):
        self.assertEqual(image_store.image_urls("https://a.in/1.jpg | https://a.in/2.jpg, https://a.in/1.jpg"), ["https://a.in/1.jpg", "https://a.in/2.jpg"])


if __name__ == "__main__":
    unittest.main()
