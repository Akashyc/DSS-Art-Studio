"""Run with .runtime/media-tools/Scripts/python.exe -I -B tests/test_portrait.py."""
import hashlib
import unittest
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
from PIL import Image

main = run_path(str(Path(__file__).resolve().parents[1] / "scripts/media-tools/portrait.py"))["main"]


class PortraitTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.src = self.root / "原稿.png"
        self.out = self.root / "立绘.png"
        self.mask = self.root / "蒙版.png"
        self.args = ["--input", str(self.src), "--output", str(self.out), "--mask-out", str(self.mask)]

    def test_original_alpha_and_hidden_rgb_are_preserved(self):
        source = Image.new("RGBA", (5, 1), (220, 240, 255, 255))
        weights = bytes([0, 1, 64, 245, 255])
        source.putalpha(Image.frombytes("L", source.size, weights))
        source.save(self.src)
        before = self.src.read_bytes()
        stats = main([*self.args, "--method", "dual", "--check"])
        self.assertFalse(self.mask.exists() or self.out.exists())
        self.assertEqual(stats, dict(method="original", width=5, height=1, transparent=1, partial=3, opaque=1))
        self.assertEqual(main(self.args), stats)
        with Image.open(self.out) as output, Image.open(self.mask) as mask:
            self.assertEqual((output.format, output.mode, mask.mode), ("PNG", "RGBA", "L"))
            self.assertEqual(output.tobytes(), source.tobytes())
            self.assertEqual(mask.tobytes(), weights)
        self.assertEqual(self.src.read_bytes(), before)
        with self.assertRaises(FileExistsError):
            main(self.args)

    def test_correction_replaces_alpha_and_respects_exif(self):
        exif = Image.Exif()
        exif[274] = 6
        Image.new("RGBA", (2, 3), (10, 20, 30, 90)).save(self.src, exif=exif)
        edit = self.root / "修正.png"
        args = [*self.args, "--mask-in", str(edit)]
        Image.new("L", (2, 3)).save(edit)
        with self.assertRaisesRegex(ValueError, "尺寸"):
            main(args)
        for level in (0, 255):
            Image.new("L", (3, 2), level).save(edit)
            with self.assertRaisesRegex(ValueError, "全空或全满"):
                main([*args, "--check"])
        weights = bytes([0, 64, 128, 192, 254, 255])
        Image.frombytes("L", (3, 2), weights).save(edit)
        self.assertEqual(main(args)["method"], "mask")
        with Image.open(self.out) as output:
            self.assertEqual(output.size, (3, 2))
            self.assertEqual(output.getchannel("A").tobytes(), weights)
            self.assertEqual(output.convert("RGB").tobytes(), bytes([10, 20, 30]) * 6)

    def test_check_resolves_available_weights_without_inference(self):
        Image.new("RGBA", (4, 3), (1, 1, 1, 0)).save(self.src)
        with self.assertRaisesRegex(ValueError, "完全透明"):
            main([*self.args, "--check"])
        Image.new("RGBA", (4, 3), "white").save(self.src)
        check = ["--check", "--models", str(self.root)]
        fake = {name: (name + ".onnx", 2, hashlib.sha256(b"ok").hexdigest()) for name in ("anime", "matting")}
        with patch.dict(main.__globals__, MODELS=fake, predict=self.fail):
            with self.assertRaisesRegex(ValueError, "没有可用"):
                main([*self.args, *check])
            (self.root / "matting.onnx").write_bytes(b"ok")
            (self.root / "anime.onnx").write_bytes(b"xx")
            self.assertEqual(main(check)["method"], "matting")
            with self.assertRaisesRegex(ValueError, "anime.onnx"):
                main([*check, "--method", "dual"])
            (self.root / "anime.onnx").write_bytes(b"ok")
            self.assertEqual(main([*self.args, *check])["method"], "dual")
        self.assertFalse(self.mask.exists() or self.out.exists())

    def test_long_dimension_limit_is_checked_before_inference(self):
        Image.new("RGB", (8192, 2)).save(self.src)
        with self.assertRaisesRegex(ValueError, "没有可用"):
            main([*self.args, "--check"])
        Image.new("RGB", (16385, 2)).save(self.src)
        with self.assertRaisesRegex(ValueError, "单边超过"):
            main([*self.args, "--check"])

    def test_dual_retains_wings_and_white_sleeves_across_strips(self):
        segment = main.__globals__["segment"]
        for color in (155, 246, 255):
            source = Image.new("RGBA", (80, 540), (color, color, color, 255))
            source.paste((210, 190, 230), (10, 0, 30, 540))
            source.paste((255, 255, 255), (30, 0, 60, 540))
            source.paste((210, 210, 210), (60, 0, 61, 540))
            a = np.zeros((540, 80), dtype=np.uint8)
            a[:, 10:60], a[:, 60] = 255, 128
            b = a.copy()
            if color == 155:
                a[:, 30:60], b[:, 10:30] = 0, 0
            if color == 255:
                source.paste((80, 80, 90), (32, 460, 58, 530))
                source.paste((255, 255, 255), (33, 461, 57, 529))
                a[:, 30:60] = 0
                b[461:529, 33:57] = 195
            results = {"anime": a, "matting": b}
            with patch.dict(main.__globals__, predict=lambda image, name, path: results[name]):
                alpha = segment(source, results)
            self.assertEqual([alpha.getpixel((x, 511)) for x in (0, 20, 40)], [0, 255, 255])
            self.assertEqual(source.getpixel((20, 512))[:3], (210, 190, 230))
            self.assertEqual(source.getpixel((40, 512))[:3], (255, 255, 255))
            self.assertEqual(alpha.getpixel((40, 512)), 255)
            self.assertEqual(alpha.getpixel((60, 511)), alpha.getpixel((60, 512)))
            self.assertEqual(source.getpixel((60, 511)), source.getpixel((60, 512)))

    def test_reference_centers_the_entire_figure_on_gray(self):
        Image.new("RGBA", (30, 60), "red").save(self.src)
        stats = main(["--reference", "--input", str(self.src), "--output", str(self.out)])
        self.assertEqual(stats, dict(method="reference", width=832, height=1248,
                                     transparent=0, partial=0, opaque=832 * 1248))
        with Image.open(self.out) as ref:
            self.assertEqual(ref.mode, "RGB")
            self.assertEqual(ref.getpixel((0, 0)), (245, 246, 249))
            red = np.asarray(ref)[:, :, 1] == 0
            rows, cols = np.where(red)
            self.assertEqual((cols.min(), rows.min(), cols.max(), rows.max()), (140, 72, 691, 1175))


if __name__ == "__main__":
    unittest.main()
