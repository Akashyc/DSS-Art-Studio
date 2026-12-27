"""Invoked only by the local task queue, with validated file paths."""
import json
import os
import sys
from pathlib import Path

# -I excludes both user site-packages and the current working directory.
sys.path.insert(0, str(Path(__file__).resolve().parent))
os.environ["OMP_NUM_THREADS"] = str(min(6, os.cpu_count() or 1))


def patch_region(method, source, mask_path, result, output, check):
    from PIL import Image, ImageOps
    image = ImageOps.exif_transpose(Image.open(source))
    mask = Image.open(mask_path).convert("L")
    if image.size != mask.size:
        raise ValueError("蒙版尺寸和底图不同，请在当前原图上重新涂抹。")
    # Keep the feathered grayscale weights for both the crop and the final composite.
    rect = mask.getbbox()
    if rect is None:
        raise ValueError("蒙版为空，请先涂抹要修复的区域。")
    # Keep context around the selection. Never rescale the unpainted part of the original.
    left, top, right, bottom = rect
    margin = max(48, max(right - left, bottom - top) // 3)
    box = (max(left - margin, 0), max(top - margin, 0),
           min(right + margin, image.width), min(bottom + margin, image.height))
    region = image.crop(box)
    if not check:
        if method == "crop":
            region.convert("RGB").save(result)
            mask.crop(box).save(output)
        else:
            patch = Image.open(result).convert("RGB").resize(region.size, Image.Resampling.LANCZOS)
            base = image.convert("RGB")
            base.paste(patch, box, mask.crop(box))
            if "A" in image.getbands():
                base.putalpha(image.getchannel("A"))
            base.save(output)
    return dict(width=image.width, height=image.height, cropWidth=region.width, cropHeight=region.height)


def main():
    method, *args = sys.argv[1:]
    check = args[-1] == "--check"
    if check:
        args.pop()
    if method in ("crop", "blend"):
        return patch_region(method, *args, check)
    if method == "rife":
        from rife import interpolate
        return interpolate(*args, check)
    if method in ("lineart", "coarse", "pose", "depth"):
        from controls import extract
        if check:
            if method == "pose":
                import rtmlib
            elif method == "depth":
                import depth_anything_v2.dpt
            else:
                import torch
        return extract(method, args[0], args[1], args[2:], check)
    raise ValueError("未知媒体任务")


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception as error:
        sys.exit(f"{type(error).__name__}: {error}")
