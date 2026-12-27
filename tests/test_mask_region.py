"""Run with .runtime/media-tools/Scripts/python.exe -I -B tests/test_mask_region.py."""
from io import BytesIO
from pathlib import Path
from runpy import run_path
import unittest

from PIL import Image


patch_region = run_path(str(Path(__file__).resolve().parents[1] / "scripts/media-tools/run.py"))["patch_region"]


def png(image=None):
    stream = BytesIO()
    stream.name = "synthetic.png"
    if image is not None:
        image.save(stream)
    return stream


class MaskRegionTest(unittest.TestCase):
    def test_crop_and_blend_preserve_weights_and_original(self):
        size = (200, 160)
        original = png(Image.new("RGBA", size, (0, 0, 0, 170)))
        before = original.getvalue()
        weights = Image.new("L", size)
        for x, weight in enumerate((1, 64, 127, 128, 192, 255), start=100):
            weights.putpixel((x, 80), weight)
        mask, crop, cropped_mask, output = png(weights), png(), png(), png()
        patch_region("crop", original, mask, crop, cropped_mask, False)
        self.assertEqual(Image.open(cropped_mask).tobytes(), weights.crop((52, 32, 154, 129)).tobytes())
        white = png(Image.new("RGB", (16, 16), "white"))
        patch_region("blend", original, mask, white, output, False)
        expected = Image.merge("RGBA", (weights, weights, weights, Image.new("L", size, 170)))
        self.assertEqual(Image.open(output).tobytes(), expected.tobytes())
        self.assertEqual(original.getvalue(), before)


if __name__ == "__main__":
    unittest.main()
