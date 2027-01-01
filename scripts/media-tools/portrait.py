"""Local CPU extraction and reference preparation for the studio task queue."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

try:
    from PIL import Image, ImageOps
except ImportError:
    sys.exit('未找到图片处理组件，请重新安装媒体工具。')

MODELS = {
    'anime': ('isnetis.onnx', 176069933, 'f15622d853e8260172812b657053460e20806f04b9e05147d49af7bed31a6e99'),
    'matting': ('birefnet.onnx', 972667742, '6065d27c615ea27308f5b88598dd8db116eb07436c7a323ca40d13b2866c309e'),
}


def select_models(directory, method):
    selected = {}
    for name, (filename, size, sha) in MODELS.items():
        if method not in ('auto', 'dual', name):
            continue
        path = directory / filename if directory else None
        try:
            if path and path.is_file() and path.stat().st_size == size:
                with path.open('rb') as f:
                    if hashlib.file_digest(f, 'sha256').hexdigest() == sha:
                        selected[name] = path
                        continue
        except OSError:
            # Auto may still have a second usable model.
            pass
        if method != 'auto':
            raise ValueError(f'缺少或损坏的去背模型 {filename}，请在透明立绘工具中安装。')
    if not selected:
        raise ValueError('没有可用的去背模型，请先在透明立绘工具中安装。')
    return selected


def read_image(path, *, mask=False, png_only=False):
    try:
        with Image.open(path, formats=['PNG', 'JPEG', 'WEBP', 'BMP']) as src:
            if png_only and src.format != 'PNG':
                raise ValueError('三视图需要已去背的透明 PNG。')
            if src.width * src.height > 8192 ** 2 or max(src.size) > 16384:
                raise ValueError('图片超过 8192² 像素或单边超过 16384，请先缩小。')
            if getattr(src, 'is_animated', False):
                raise ValueError('请使用单帧图片制作立绘。')
            ImageOps.exif_transpose(src, in_place=True)
            if mask:
                return src.convert('L')
            return src.convert('RGBA' if src.has_transparency_data else 'RGB')
    except (Image.DecompressionBombError, OSError, SyntaxError) as error:
        raise ValueError('图片损坏或格式不支持，请重新选择静态 PNG、JPEG、WebP 或 BMP。') from error


def predict(image, name, path):
    import numpy as np
    import onnxruntime as ort

    size = 1024
    anime = name == 'anime'
    factor = size / max(image.size)
    w, h = [max(1, int(n * factor)) for n in image.size] if anime else (size, size)
    left, top = (size - w) // 2, (size - h) // 2
    x = np.zeros((size, size, 3), dtype=np.float32)
    x[top:top + h, left:left + w] = image.resize((w, h), Image.Resampling.BILINEAR).convert('RGB')
    x /= 255
    if not anime:
        x -= (.485, .456, .406)
        x /= (.229, .224, .225)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 6
    options.inter_op_num_threads = 1
    options.log_severity_level = 3
    try:
        model = ort.InferenceSession(str(path), options, providers=['CPUExecutionProvider'])
        data = np.ascontiguousarray(x.transpose(2, 0, 1)[None])
        y = model.run(None, {model.get_inputs()[0].name: data})[-1]
    except Exception as error:
        raise ValueError(f'{path.name} 本地推理失败，请检查媒体工具和可用内存。') from error
    if y.shape != (1, 1, size, size) or not np.isfinite(y).all():
        raise ValueError('模型返回了无效的去背蒙版。')
    y = y[0, 0, top:top + h, left:left + w]
    if not anime:
        y = 1 / (1 + np.exp(-np.clip(y, -50, 50)))
    return (np.clip(y, 0, 1) * 255).round().astype(np.uint8)


def background(image, masks):
    import cv2
    import numpy as np

    # Estimate the backdrop only where all requested models agree it is empty.
    w, h = image.size
    scale = min(1, 512 / max(w, h))
    size = max(1, round(w * scale)), max(1, round(h * scale))
    pixels = np.asarray(image.resize(size, Image.Resampling.BILINEAR).convert('RGB'))
    empty = np.maximum.reduce([cv2.resize(m, size) for m in masks]) < 3
    if empty.mean() < .02:
        return None
    samples = pixels[empty]
    color = np.array([np.bincount(c).argmax() for c in samples.T], dtype=np.float32)
    distance = np.abs(samples - color).max(axis=1)
    if (distance > 10).mean() < .04 or (color.min() > 212 and (distance > 20).mean() < .04):
        return color
    return None


def smooth(x, low, high):
    t = ((x - low) / (high - low)).clip(0, 1)
    return t * t * (3 - 2 * t)


def white_highlights(image, anime, matting):
    """Protect enclosed white fabric and highlights without keying out the white background by RGB."""
    import cv2
    import numpy as np

    # Bound the label map even on 8K sheets. Estimate foreground support per connected patch.
    scale = min(1, 2048 / max(image.size))
    size = tuple(max(1, round(n * scale)) for n in image.size)
    pixels = np.asarray(image.resize(size, Image.Resampling.BILINEAR).convert('RGB'))
    white = (pixels.min(axis=2) >= 243).astype(np.uint8)
    count, labels = cv2.connectedComponents(white, connectivity=4)
    support = np.maximum(cv2.resize(matting, size), cv2.resize(anime, size) * np.float32(.86))
    areas = np.bincount(labels.ravel(), minlength=count)
    mean = np.bincount(labels.ravel(), weights=support.ravel(), minlength=count) / np.maximum(areas, 1)
    keep = (mean > 186) | ((areas < 130 * scale ** 2) & (mean > 122))
    keep[0] = False
    keep[labels[[0, -1]]] = False
    keep[labels[:, [0, -1]]] = False
    protected = cv2.dilate(keep[labels].astype(np.uint8), np.ones((5, 5), np.uint8))
    return cv2.resize(protected, image.size, interpolation=cv2.INTER_NEAREST)


def blend_band(rgb, anime, matting, color, protected):
    import cv2
    import numpy as np

    if color is None:
        # Complex scenes do not have a reliable colour key.
        return rgb, cv2.addWeighted(anime, .21, matting, .79, 0)

    kernel = np.ones((5, 5), np.uint8)
    if protected is not None:
        # A pure white reference sheet can contain white-on-white sleeves and line art.
        guide = np.maximum(matting, anime * np.float32(.86))
        delta = rgb - color
        depth = np.maximum(0, -delta.min(axis=2))
        neighborhood = np.ones((7, 7), np.uint8)
        peak = cv2.dilate(np.where(guide > 12, depth, 0), neighborhood)
        low = cv2.erode(depth, neighborhood)
        contrast = ((depth - 2) / (np.maximum(peak, 25) - 2)).clip(0, 1)
        ratio = np.maximum(guide / 50, (depth - 12) / 62).clip(0, 1)
        line = np.maximum(guide / 255, contrast * ratio)
        alpha = np.maximum(depth / 255, line * np.where(low < 10, ((depth - 2) / 21).clip(0, 1), 1))
        alpha[(low < 8) & (depth < 4)] = 0
        alpha = np.maximum(alpha, ((guide - 150) / 81).clip(0, 1))
        alpha[(guide < 2) & (depth < 12)] = 0
        alpha[protected > 0] = 1
        minimum = 1 / 255
    elif color.min() > 212:
        # Light textured sheets: estimate the background locally to keep pale hair and white sleeves.
        guide = cv2.addWeighted(anime, .21 / 255, matting, .79 / 255, 0, dtype=cv2.CV_32F)
        empty = ((anime < 15) & (matting < 9)).astype(np.float32)
        weight = cv2.blur(empty, (29, 29))
        mean = cv2.blur(rgb * empty[..., None], (29, 29))
        mean /= np.maximum(weight, .01)[..., None]
        mean[weight < .01] = color
        color = mean
        delta = rgb - color
        depth = np.abs(delta).max(axis=2)
        peak = cv2.dilate(np.where(guide > .1, depth, 0), kernel)
        drop = -delta.mean(axis=2)
        ink = cv2.dilate(np.where(guide > .1, drop, 0), kernel)
        contrast = depth / np.maximum(22, peak)
        edge = smooth(ink, 25, 64) * (1 - smooth(guide, .59, .94))
        shade = np.maximum(guide, np.minimum(1, contrast) * np.sqrt(guide))
        limit = np.where(delta > 0, 255 - color, color)
        floor = (np.abs(delta) / np.maximum(1, limit)).max(axis=2)
        shade = np.maximum(shade, np.minimum(1, floor) * smooth(guide, .004, .18))
        alpha = np.maximum(smooth(guide, .82, 1), smooth(depth, 2, 12) * shade)
        alpha = alpha * (1 - edge) + edge * np.clip(drop / np.maximum(ink, 12), 0, 1)
        glare = (drop < 0) & (ink > 20) & (guide < .54)
        alpha[glare] *= smooth(guide[glare], .32, .54) * .4
        alpha[guide > .98] = 1
        alpha[guide < .004] = 0
        minimum = .21
    else:
        # On a uniform plate one model can miss an entire wing or tail.
        guide = np.maximum(anime, matting * np.float32(.87))
        delta = rgb - color
        depth = np.abs(delta).max(axis=2)
        area = cv2.blur(depth, (5, 5))
        peak = cv2.dilate(depth, kernel).clip(18, 38)
        coverage = smooth(area, 7, 30)
        detail = smooth(depth, 3, peak) * smooth(guide, 5, 86) * (.74 + .26 * coverage)
        blend = smooth(guide, 4, 210) * (.45 + .55 * coverage)
        alpha = np.maximum(smooth(guide, 96, 223), np.maximum(detail, blend))
        alpha *= np.maximum(smooth(depth, 2, 8), np.maximum(smooth(area, 10, 28), smooth(guide, 152, 224)))
        alpha[guide <= 6] = 0
        alpha = np.maximum(alpha, smooth(np.ptp(delta, axis=2), 5, 12))
        alpha[guide >= 224] = 1
        minimum = .52

    alpha[alpha < .02] = 0
    alpha[alpha > .98] = 1
    # Undo the plate colour only on soft edges. Preserve the RGB of solid pixels exactly.
    soft = (alpha > 0) & (alpha < 1)
    original = rgb.copy()
    base = color[soft] if color.ndim == 3 else color
    rgb_soft = base + delta[soft] / np.maximum(minimum, alpha[soft, None])
    original[soft] = rgb_soft.round().clip(0, 255).astype(np.uint8)
    return original, (alpha * 255).round().astype(np.uint8)


def segment(image, models):
    import cv2
    import numpy as np

    cv2.setNumThreads(1)
    small = [predict(image, name, path) for name, path in models.items()]
    if len(small) == 1:
        return Image.fromarray(cv2.resize(small[0], image.size))
    color = background(image, small)
    a, b = [cv2.resize(mask, image.size) for mask in small]
    protected = white_highlights(image, a, b) if color is not None and color.min() >= 253 else None
    # Process a strip at a time. Each strip includes a halo for the local filters.
    mask = Image.new('L', image.size)
    w, h = image.size
    step = min(512, max(32, 524288 // w))
    previous = None
    for y in range(0, h, step):
        end = min(y + step, h)
        start, stop = max(0, y - 16), min(h, end + 16)
        tile = image.crop((0, start, w, stop)).convert('RGB')
        # The preceding strip was already cleaned in place. Restore its unmodified halo.
        if previous is not None:
            tile.paste(previous, (0, 0))
        previous = tile.crop((0, end - start - 16, w, end - start)) if end < h else None
        white = protected[start:stop] if protected is not None else None
        rgb, alpha = blend_band(np.asarray(tile), a[start:stop], b[start:stop], color, white)
        rows = slice(y - start, end - start)
        image.paste(Image.fromarray(rgb[rows]), (0, y))
        mask.paste(Image.fromarray(alpha[rows]), (0, y))
    return mask


def sheet_figure(path):
    import cv2
    import numpy as np

    image = read_image(path, png_only=True)
    # Bound the connected-component map even for 8K inputs. Use it only to size the crop.
    image.thumbnail((1664, 2496), Image.Resampling.BOX)
    alpha = image.getchannel('A') if image.mode == 'RGBA' else None
    if alpha is None or alpha.getextrema()[0] >= 8:
        raise ValueError('三视图需要已去背的透明 PNG。')
    _, _, stats, _ = cv2.connectedComponentsWithStats((np.asarray(alpha) >= 8).astype('uint8'))
    parts = stats[1:]
    if not len(parts):
        raise ValueError('视图完全透明，无法排版。')
    # Isolated specks should not set the baseline. Retain fine hair and wings attached to the figure.
    parts = parts[parts[:, 4] >= max(2, parts[:, 4].max() // 5000)]
    if not len(parts):
        raise ValueError('未找到完整的人物轮廓。')
    left, top = parts[:, :2].min(axis=0)
    right, bottom = (parts[:, :2] + parts[:, 2:4]).max(axis=0)
    return image.crop((left, top, right, bottom))


def render_sheet(args):
    if len(args.sheet) != 3:
        raise ValueError('请按顺序提供正面、侧面、背面三张透明 PNG。')
    if not args.output or args.output.suffix.lower() != '.png':
        raise ValueError('请指定三视图的 PNG 输出位置。')
    if args.reference or args.input or args.mask_in or args.mask_out or args.models or args.check or args.method != 'auto':
        raise ValueError('三视图排版仅需正面、侧面、背面三张图和输出位置。')
    if args.output.exists():
        raise FileExistsError
    figures = []
    for label, path in zip(('正面', '侧面', '背面'), args.sheet):
        try:
            figures.append(sheet_figure(path))
        except ValueError as error:
            raise ValueError(f'{label}图无法使用。{error}') from error
    height = min(1104, *(736 * im.height // im.width for im in figures))
    if not height:
        raise ValueError('人物轮廓过宽，请检查透明蒙版。')
    sheet = Image.new('RGBA', (2496, 1248))
    for i, figure in enumerate(figures):
        width = max(1, round(figure.width * height / figure.height))
        cell = figure.resize((width, height), Image.Resampling.LANCZOS)
        sheet.alpha_composite(cell, (i * 832 + (832 - width) // 2, (1248 - height) // 2))
    with args.output.open('xb') as out:
        sheet.save(out, 'PNG')
    return dict(method='sheet', width=sheet.width, height=sheet.height)


def run(args):
    if args.sheet is not None:
        return render_sheet(args)
    if args.reference and args.mask_in:
        raise ValueError('角色参考图不能同时传入修正蒙版。')
    if not args.input and (args.reference or args.mask_in or not args.check):
        raise ValueError('请选择立绘原件。')
    if not args.check:
        if not args.output or (not args.reference and not args.mask_out):
            raise ValueError('请指定立绘和蒙版的输出位置。')
        if args.mask_out and args.output.resolve() == args.mask_out.resolve():
            raise ValueError('立绘与蒙版需分别保存。')
        if args.output.exists() or (not args.reference and args.mask_out.exists()):
            raise FileExistsError
    image = read_image(args.input) if args.input else None
    width, height = image.size if image else (0, 0)
    mask = image.getchannel('A') if image and image.mode == 'RGBA' else None
    low, high = mask.getextrema() if mask else (255, 255)
    if high == 0:
        raise ValueError('原图完全透明，无法提取人物。')
    if args.reference:
        width, height = 832, 1248
        if not args.check:
            factor = min(736 / image.width, 1104 / image.height)
            size = tuple(max(1, round(v * factor)) for v in image.size)
            figure = image.resize(size, Image.Resampling.LANCZOS)
            image = Image.new('RGB', (width, height), (245, 246, 249))
            image.paste(figure, ((width - size[0]) // 2, (height - size[1]) // 2),
                        figure if figure.mode == 'RGBA' else None)
        mask = Image.new('L', (width, height), 255)
        method = 'reference'
    elif args.mask_in:
        mask = read_image(args.mask_in, mask=True)
        if mask.size != image.size:
            raise ValueError('蒙版尺寸与原稿不符，请在当前原稿上重新修正。')
        method = 'mask'
    elif low < 255:
        method = 'original'
    else:
        models = select_models(args.models, args.method)
        method = 'dual' if len(models) == 2 else next(iter(models))
        mask = None
        if not args.check:
            mask = segment(image, models)

    transparent = partial = opaque = 0
    if mask:
        hist = mask.histogram()
        transparent, opaque = hist[0], hist[-1]
        total = width * height
        partial = total - transparent - opaque
        if method not in ('original', 'reference') and (transparent == total or opaque == total):
            raise ValueError('蒙版全空或全满，请检查原图和涂抹范围。')

    if not args.check:
        if not args.reference:
            image.putalpha(mask)
        with args.output.open('xb') as out:
            if args.reference:
                image.save(out, 'PNG')
            else:
                with args.mask_out.open('xb') as alpha:
                    image.save(out, 'PNG')
                    mask.save(alpha, 'PNG')
    return dict(method=method, width=width, height=height,
                transparent=transparent, partial=partial, opaque=opaque)


class PortraitArguments(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError('立绘参数无效，请检查输入、输出及去背方式。')


def main(argv=None):
    parser = PortraitArguments(allow_abbrev=False)
    parser.add_argument('--sheet', type=Path, nargs='*', metavar='VIEW', help='FRONT SIDE BACK')
    parser.add_argument('--input', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--mask-in', type=Path)
    parser.add_argument('--mask-out', type=Path)
    parser.add_argument('--method', choices=['auto', 'anime', 'matting', 'dual'], default='auto')
    parser.add_argument('--models', type=Path)
    parser.add_argument('--reference', action='store_true')
    parser.add_argument('--check', action='store_true')
    return run(parser.parse_args(argv))


if __name__ == '__main__':
    sys.stderr.reconfigure(encoding='utf-8')
    try:
        print(json.dumps(main()))
    except ValueError as error:
        sys.exit(str(error))
    except ImportError:
        sys.exit('媒体工具依赖不完整，请重新安装媒体工具。')
    except FileExistsError:
        sys.exit('输出已存在，请另选保存位置。')
    except MemoryError:
        sys.exit('处理立绘时内存不足，请等待资源释放。')
    except OSError:
        sys.exit('无法读写立绘、蒙版或去背权重，请检查本机文件。')
    except Exception as error:
        sys.exit(f'立绘处理失败（{type(error).__name__}），请检查图片和媒体工具。')
