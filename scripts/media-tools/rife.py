"""RIFE v4.26 midpoint inference using the CPU and a rolling pair of frames."""
import json
import subprocess
import sys
from fractions import Fraction

import cv2
import numpy as np
import torch
import torch.nn.functional as F
from safetensors.torch import load_file


class Midpoint:
    def __init__(self, model, width, height):
        self.weights = {k: v.float() for k, v in load_file(model).items()}
        self.pad = (0, -width % 64, 0, -height % 64)
        w, h = width + self.pad[1], height + self.pad[3]
        y, x = torch.meshgrid(torch.linspace(-1, 1, h), torch.linspace(-1, 1, w), indexing="ij")
        self.grid = torch.stack((x, y), dim=-1)
        self.delta = torch.tensor([2 / (w - 1), 2 / (h - 1)])

    def conv(self, x, key, stride=1, transpose=False):
        op = F.conv_transpose2d if transpose else F.conv2d
        return op(x, self.weights[key + ".weight"], self.weights[key + ".bias"], stride, 1)

    def prepare(self, frame):
        x = torch.from_numpy(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)).permute(2, 0, 1).float()[None] / 255
        rgb = F.pad(x, self.pad, mode="replicate")
        x = rgb
        for i in range(3):
            x = F.leaky_relu(self.conv(x, f"encode.cnn{i}", 2 if not i else 1), 0.2)
        return torch.cat((rgb, self.conv(x, "encode.cnn3", 2, True)), 1)

    def warp(self, tensor, displacement):
        coords = self.grid + displacement.permute(0, 2, 3, 1) * self.delta
        return F.grid_sample(tensor, coords, padding_mode="border", align_corners=True)

    def between(self, first, second):
        left, right = first, second
        when = torch.full_like(first[:, :1], 0.5)
        flow = None
        for index, scale in enumerate((16, 8, 4, 2, 1)):
            prefix = f"blocks.{index}."
            inputs = [left[:, :3], right[:, :3], left[:, 3:], right[:, 3:], when]
            if flow is not None:
                inputs.extend((mask, latent, flow / scale))
            x = F.interpolate(torch.cat(inputs, 1), scale_factor=1 / scale, mode="bilinear", align_corners=False)
            for j in range(2):
                x = F.leaky_relu(self.conv(x, prefix + f"conv0.{j}.0", 2), 0.2)
            for j in range(8):
                base = prefix + f"convblock.{j}."
                x = F.leaky_relu(x + self.conv(x, base + "conv") * self.weights[base + "beta"], 0.2)
            decoded = F.pixel_shuffle(self.conv(x, prefix + "lastconv.0", 2, True), 2)
            result = F.interpolate(decoded, scale_factor=scale, mode="bilinear", align_corners=False)
            correction, mask, latent = result.split([4, 1, 8], dim=1)
            flow = correction * scale if flow is None else flow + correction * scale
            left = self.warp(first, flow[:, :2])
            right = self.warp(second, flow[:, 2:])
        mid = torch.lerp(right[:, :3], left[:, :3], mask.sigmoid())
        return (mid[0].permute(1, 2, 0) * 255).round().clamp(0, 255).byte().numpy()


@torch.inference_mode()
def interpolate(source, output, model, ffmpeg, ffprobe, check):
    info = json.loads(subprocess.check_output([
        ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=avg_frame_rate,r_frame_rate", "-of", "json", source]))
    stream = info["streams"][0]
    fps = Fraction(stream["avg_frame_rate"])
    if fps <= 0 or fps > 120:
        raise ValueError("无法识别输入帧率。")
    cap = cv2.VideoCapture(source)
    try:
        ok, previous = cap.read()
        if not ok:
            raise ValueError("读不到原片画面。")
        h, w = previous.shape[:2]
        count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        if count == 1:
            raise ValueError("插帧需要至少两帧画面。")
        if check:
            return dict(width=w, height=h, fps=float(fps * 2))
        midpoint = Midpoint(model, w, h)
        before = midpoint.prepare(previous)
        cmd = [ffmpeg, "-nostdin", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
               "-s", f"{w}x{h}", "-r", str(fps * 2), "-i", "pipe:0", "-i", source,
               "-map", "0:v", "-map", "1:a:0?", "-c:v", "libx264", "-crf", "16", "-preset", "fast",
               "-pix_fmt", "yuv420p" if not (w % 2 or h % 2) else "yuv444p",
               "-c:a", "aac", "-af", "apad", "-shortest", "-movflags", "+faststart", output]
        with subprocess.Popen(cmd, stdin=subprocess.PIPE) as enc:
            frames = 1
            while True:
                ok, current = cap.read()
                if not ok:
                    break
                after = midpoint.prepare(current)
                enc.stdin.write(cv2.cvtColor(previous, cv2.COLOR_BGR2RGB).tobytes())
                enc.stdin.write(midpoint.between(before, after)[:h, :w].tobytes())
                previous, before = current, after
                frames += 1
                if count and frames % 4 == 0:
                    print(f"RIFE {frames}/{count} · {min(98, frames * 100 // count)}%", file=sys.stderr)
            # Hold the final frame for its original duration, keeping the soundtrack aligned.
            enc.stdin.write(cv2.cvtColor(previous, cv2.COLOR_BGR2RGB).tobytes() * 2)
        if enc.returncode or frames < 2:
            raise ValueError("插帧视频编码失败。")
        return dict(width=w, height=h, frames=frames * 2, fps=float(fps * 2))
    finally:
        cap.release()
