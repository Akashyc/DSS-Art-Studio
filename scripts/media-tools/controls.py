"""Offline inference for the control maps registered in the studio catalog."""
import cv2
import numpy as np
from PIL import Image, ImageOps


def lineart(rgb, path):
    import torch
    from torch.nn import functional as F
    state = torch.load(path, map_location="cpu", weights_only=True)
    # sk_model: 7x7 stem, two downscales, three residual units, two upscales.
    def layer(x, key, *, stride=1, reflect=0, up=False, activate=True, norm=True):
        weight, bias = state[key + ".weight"], state[key + ".bias"]
        if up:
            x = F.conv_transpose2d(x, weight, bias, 2, 1, output_padding=1)
        elif reflect:
            x = F.conv2d(F.pad(x, (reflect,) * 4, "reflect"), weight, bias)
        else:
            x = F.conv2d(x, weight, bias, stride, 1)
        if norm:
            x = F.instance_norm(x)
        return F.relu(x) if activate else x

    h, w = rgb.shape[:2]
    rgb = cv2.copyMakeBorder(rgb, 0, -h % 4, 0, -w % 4, cv2.BORDER_REFLECT)
    x = torch.from_numpy(rgb).permute(2, 0, 1)[None].float() / 255
    with torch.inference_mode():
        x = layer(x, "model0.1", reflect=3)
        x = layer(layer(x, "model1.0", stride=2), "model1.3", stride=2)
        for i in range(3):
            key = f"model2.{i}.conv_block."
            y = layer(x, key + "1", reflect=1)
            x = x + layer(y, key + "5", reflect=1, activate=False)
        x = layer(layer(x, "model3.0", up=True), "model3.3", up=True)
        logits = layer(x, "model4.1", reflect=3, activate=False, norm=False)
        return (logits[0, 0, :h, :w].sigmoid() * 255).round().byte().numpy()


def pose(bgr, detector, keypoints):
    from rtmlib import Wholebody, draw_skeleton
    model = Wholebody(det=detector, pose=keypoints, to_openpose=True, backend="onnxruntime", device="cpu")
    # This YOLOX checkpoint is multiclass. Only human boxes belong in the pose estimator.
    model.det_model.det_mode = "multiclass"
    model.det_model.score_thr = 0.33
    model.det_model.nms_thr = 0.60
    boxes, categories = model.det_model(bgr)
    joints, scores = model.pose_model(bgr, bboxes=boxes[categories == 0])
    # Wholebody also tries the full frame when detection misses a stylized figure.
    keep = (scores[:, :18] >= 0.30).sum(axis=1) >= 5
    if not keep.any():
        raise ValueError("没有识别到完整骨架，请使用能看清肩、肘和躯干的图片。")
    stroke = max(2, round(min(bgr.shape[:2]) / 160))
    skeleton = draw_skeleton(np.zeros_like(bgr), joints[keep], scores[keep],
                             openpose_skeleton=True, kpt_thr=0.30, radius=stroke, line_width=stroke)
    return cv2.cvtColor(skeleton, cv2.COLOR_BGR2RGB)


def depth(bgr, path):
    import torch
    from depth_anything_v2.dpt import DepthAnythingV2
    model = DepthAnythingV2(encoder="vitl", features=256, out_channels=[256, 512, 1024, 1024])
    model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True, mmap=True), assign=True)
    with torch.inference_mode():
        values = model.eval().infer_image(bgr, min(518, max(28, int(1036 * min(bgr.shape[:2]) / max(bgr.shape[:2])))))
    return cv2.normalize(values, None, 0, 255, cv2.NORM_MINMAX, dtype=cv2.CV_8U)


def extract(method, source, out, models, check):
    image = ImageOps.exif_transpose(Image.open(source)).convert("RGB")
    if min(image.size) < 16:
        raise ValueError("控制图原件宽高至少 16 像素。")
    original_size = image.size
    image.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
    if not check:
        rgb = np.asarray(image)
        if method == "pose":
            values = pose(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), *models)
        elif method == "depth":
            values = depth(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), models[0])
        else:
            values = lineart(rgb, models[0])
        Image.fromarray(values).resize(original_size, Image.Resampling.LANCZOS).save(out)
    return dict(width=original_size[0], height=original_size[1])
