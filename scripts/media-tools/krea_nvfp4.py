"""Repack the pinned Comfy-Org/Krea-2 Turbo weights for sd.cpp 43c763e.

No floating-point requantization. The caller publishes the new file only
after a successful exit. Input and output must be distinct absolute paths.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import struct

import numpy as np


SOURCE_SHA256 = "61527003b2d537055494d01bc8efe51d6e86e64192ba23e3721a5647231fe394"
SOURCE_SIZE = 7_673_668_448
GGUF_SIZE = 7_673_601_888
F32, BF16, NVFP4 = 0, 30, 40


def repack(weights, scales):
    """Convert whole 128-row tiles to ggml blocks of 64 weights (36 bytes)."""
    rows, packed_cols = weights.shape
    if rows % 128 or packed_cols % 32 or scales.shape != (rows, packed_cols // 8):
        raise ValueError("NVFP4 权重与分块缩放尺寸不符")
    if scales.max() >= 127:
        raise ValueError("NVFP4 分块缩放含负值或非有限值")
    blocks = packed_cols // 32
    out = np.empty((rows, blocks, 36), dtype=np.uint8)
    # comfy_kitchen.float_utils.from_blocked interleaves four groups of 32 rows.
    tiled = scales.reshape(rows // 128, blocks, 32, 4, 4)
    out[:, :, :4] = tiled.transpose(0, 3, 2, 1, 4).reshape(rows, blocks, 4)
    # leejet/ggml 26f3353, dequantize_row_nvfp4: (j, j+8) low first.
    # Comfy stores (2j, 2j+1) high first. E4M3 scales stay bit-identical.
    halves = weights.reshape(rows, blocks, 4, 2, 4)
    lo, hi = halves[..., 0, :], halves[..., 1, :]
    values = out[:, :, 4:].reshape(rows, blocks, 4, 8)
    values[..., ::2] = (lo >> 4) | (hi & 0xF0)
    values[..., 1::2] = (lo & 0x0F) | (hi << 4)
    return out


def tensors(header):
    layers = json.loads(header["__metadata__"]["_quantization_metadata"])["layers"]
    if len(layers) != 256 or len(header) != 943:
        raise ValueError("Krea2 Turbo NVFP4 层数不符")
    for name, entry in header.items():
        if name == "__metadata__" or name.endswith(".weight_scale"):
            continue
        shape = entry["shape"]
        start, end = entry["data_offsets"]
        if entry["dtype"] == "BF16" and end - start == 2 * math.prod(shape):
            yield name, BF16, shape, start, end - start
        elif name.endswith(".weight_scale_2") and entry["dtype"] == "F32" and not shape and end - start == 4:
            # sd.cpp Linear applies this scalar after the matrix product.
            yield name.removesuffix("_2"), F32, [1], start, 4
        else:
            rows, cols = shape
            scale = header[name + "_scale"]
            a, b = scale["data_offsets"]
            if (entry["dtype"] != "U8" or layers[name.removesuffix(".weight")]["format"] != "nvfp4"
                    or rows % 128 or cols % 32 or end - start != rows * cols
                    or scale["dtype"] != "F8_E4M3" or scale["shape"] != [rows, cols // 8]
                    or b - a != rows * cols // 8):
                raise ValueError(f"NVFP4 布局不符: {name}")
            yield name, NVFP4, [rows, cols * 2], start, rows * cols * 9 // 8


def gguf_header(items):
    info = bytearray(struct.pack("<4sIQQ", b"GGUF", 3, len(items), 0))
    offset = 0
    for name, kind, shape, _, size in items:
        key = name.encode("ascii")
        info += struct.pack("<Q", len(key)) + key
        info += struct.pack(f"<I{len(shape)}QIQ", len(shape), *reversed(shape), kind, offset)
        offset += size + (-size % 32)
    info += bytes(-len(info) % 32)
    return info, len(info) + offset


def convert(source, destination):
    if not source.is_absolute() or not destination.is_absolute():
        raise ValueError("输入和输出需要使用绝对路径")
    with source.open("rb") as src:
        if src.seek(0, 2) != SOURCE_SIZE:
            raise ValueError("Krea2 Turbo NVFP4 原文件大小不符")
        src.seek(0)
        if hashlib.file_digest(src, "sha256").hexdigest() != SOURCE_SHA256:
            raise ValueError("Krea2 Turbo NVFP4 原文件 SHA-256 不符")
        src.seek(0)
        header_len, = struct.unpack("<Q", src.read(8))
        header = json.loads(src.read(header_len))
        base = src.tell()
        items = list(tensors(header))
        info, total = gguf_header(items)
        if len(items) != 686 or total != GGUF_SIZE:
            raise ValueError("GGUF 目录与预期大小不符")

        with destination.open("xb") as dst:
            dst.write(info)
            for name, kind, shape, start, size in items:
                src.seek(base + start)
                if kind == NVFP4:
                    rows, cols = shape
                    scale_start = header[name + "_scale"]["data_offsets"][0]
                    mult = cols // 16
                    for row in range(0, rows, 512):
                        count = min(rows - row, 512)
                        src.seek(base + scale_start + row * mult)
                        scales = np.frombuffer(src.read(count * mult), np.uint8).reshape(count, mult)
                        src.seek(base + start + row * cols // 2)
                        weights = np.frombuffer(src.read(count * cols // 2), np.uint8).reshape(count, cols // 2)
                        dst.write(repack(weights, scales))
                else:
                    for pos in range(0, size, 8 << 20):
                        dst.write(src.read(min(8 << 20, size - pos)))
                dst.write(bytes(-size % 32))
            if dst.tell() != total:
                raise ValueError("GGUF 输出大小不符")
    print(f"GGUF v3 NVFP4: {len(items)} tensors, {total} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    convert(args.source, args.destination)
