"""Run with .runtime/media-tools/Scripts/python.exe -I -B tests/test_krea_nvfp4.py."""
from pathlib import Path
from runpy import run_path
import struct
import unittest

import numpy as np


nv = run_path(str(Path(__file__).resolve().parents[1] / "scripts/media-tools/krea_nvfp4.py"))


class KreaNvfp4Test(unittest.TestCase):
    def test_ggml_blocks_preserve_both_nibbles_and_tiled_scales(self):
        # Two row tiles and three column tiles, every possible input byte.
        packed = np.arange(256 * 96, dtype=np.uint8).reshape(256, 96)
        scales = (np.arange(256 * 12) % 127).astype(np.uint8).reshape(256, 12)
        out = nv["repack"](packed, scales)
        self.assertEqual(out.shape, (256, 3, 36))
        for row in range(256):
            for col in range(3):
                block = out[row, col]
                tile = row // 128 * 3 + col
                pos = tile * 512 + row % 32 * 16 + row % 128 // 32 * 4
                self.assertEqual(block[:4].tobytes(), scales.ravel()[pos:pos + 4].tobytes())
                decoded = []
                for group in block[4:].reshape(4, 8):
                    decoded.extend(group & 15)
                    decoded.extend(group >> 4)
                original = packed[row, col * 32:(col + 1) * 32]
                self.assertEqual(decoded, [n for byte in original for n in (byte >> 4, byte & 15)])
        with self.assertRaises(ValueError):
            nv["repack"](packed, scales[:, :-1])

    def test_gguf_dimensions_type_and_alignment(self):
        info, total = nv["gguf_header"]([("s", 0, [1], 0, 4), ("w", 40, [128, 64], 4, 4608)])
        self.assertEqual(struct.unpack_from("<4sIQQ", info), (b"GGUF", 3, 2, 0))
        self.assertEqual(struct.unpack_from("<Q1sIQQIQ", info, 24 + 33), (1, b"w", 2, 64, 128, 40, 32))
        self.assertEqual((len(info), total), (128, 4768))


if __name__ == "__main__":
    unittest.main()
