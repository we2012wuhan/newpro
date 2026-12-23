# -*- coding: utf-8 -*-
"""霓虹简约风格音频可视化 —— 冰蓝渐变柱 + 辉光 + 镜面倒影
用法:  python scripts/audio_visualizer.py <输入.mp3> [输出.mp4]
依赖:  numpy, pillow, imageio-ffmpeg
"""
import sys
import os
import math
import shutil
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

# ===================== 可调参数 =====================
W, H = 1920, 1080
FPS = 30
SR = 44100
N_BARS = 40            # 柱子数（少而宽更显质感）
WIN = 2048
MIN_F, MAX_F = 50.0, 12000.0
DB_MIN = -65.0
SMOOTH = 0.72          # 时序平滑系数 (0~1, 越大越平滑但越慢)
TITLE = ""             # 留空则用文件名

# 冰蓝色系
C_BG_TOP = (6, 8, 18)
C_BG_BOT = (12, 16, 36)
C_BAR_DARK = (13, 71, 161)     # 柱底（暗）
C_BAR_BRIGHT = (79, 195, 247)  # 柱顶（亮）
C_GLOW = (100, 210, 255)       # 辉光色
# ====================================================


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        raise SystemExit("找不到 ffmpeg，请安装或 pip install imageio-ffmpeg")


def load_audio(src, ff):
    cmd = [ff, "-v", "error", "-i", src, "-f", "s16le",
           "-acodec", "pcm_s16le", "-ac", "1", "-ar", str(SR), "-"]
    raw = subprocess.run(cmd, stdout=subprocess.PIPE).stdout
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def make_bg():
    """竖向渐变背景。"""
    top = np.array(C_BG_TOP, np.float32)
    bot = np.array(C_BG_BOT, np.float32)
    arr = np.zeros((H, W, 3), np.uint8)
    for y in range(H):
        arr[y, :] = (top + (bot - top) * (y / H)).astype(np.uint8)
    return Image.fromarray(arr, "RGB")


def make_gradient_strip(width, height):
    """生成从暗(底)到亮(顶)的竖向渐变条，用于贴到每根柱子上。"""
    strip = np.zeros((height, width, 3), np.uint8)
    dark = np.array(C_BAR_DARK, np.float32)
    bright = np.array(C_BAR_BRIGHT, np.float32)
    for i in range(height):
        t = i / max(1, height - 1)
        # 非线性映射让底部更暗、顶部更亮
        t = t ** 0.7
        strip[height - 1 - i, :] = (dark + (bright - dark) * t).astype(np.uint8)
    return Image.fromarray(strip, "RGB")


def get_font(size):
    for p in ["C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/arial.ttf",
              "C:/Windows/Fonts/msyh.ttc"]:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def render(src, dst):
    ff = find_ffmpeg()
    audio = load_audio(src, ff)
    hop = SR // FPS
    n_frames = max(1, (len(audio) - WIN) // hop + 1)

    freqs = np.fft.rfftfreq(WIN, 1.0 / SR)
    edges = np.geomspace(MIN_F, MAX_F, N_BARS + 1)
    idx = [np.searchsorted(freqs, e, "right") for e in edges]

    hann = np.hanning(WIN).astype(np.float32)
    bg = make_bg()

    # 布局
    margin = int(W * 0.08)
    gap = 6
    total_w = W - 2 * margin
    bw = (total_w - gap * (N_BARS - 1)) / N_BARS
    base_y = int(H * 0.68)
    max_h = int(H * 0.48)

    # 预计算渐变条（max_h 高，取 bw 整数宽度）
    grad_strip = make_gradient_strip(int(bw), max_h)

    font_big = get_font(40)
    font_small = get_font(24)

    title = TITLE or os.path.splitext(os.path.basename(src))[0]
    bars = np.zeros(N_BARS, dtype=np.float32)  # 当前平滑值

    # 编码进程
    enc = [ff, "-y", "-v", "error",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-i", src,
           "-map", "0:v:0", "-map", "1:a:0",
           "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-shortest", dst]
    proc = subprocess.Popen(enc, stdin=subprocess.PIPE)

    # 辉光用的小图（1/4 尺寸，省性能）
    gw, gh = W // 4, H // 4

    for fi in range(n_frames):
        seg = audio[fi * hop: fi * hop + WIN]
        if len(seg) < WIN:
            break

        spec = np.abs(np.fft.rfft(seg * hann))

        # 计算目标高度并做时序平滑
        targets = np.zeros(N_BARS, np.float32)
        for b in range(N_BARS):
            band = spec[idx[b]:max(idx[b] + 1, idx[b + 1])]
            amp = float(band.mean()) if band.size else 0.0
            db = 20 * math.log10(amp + 1e-6)
            lvl = (db - DB_MIN) / (0 - DB_MIN)
            targets[b] = min(1.0, max(0.0, lvl)) ** 1.2

        bars = bars * SMOOTH + targets * (1 - SMOOTH)
        # 防止完全归零导致不动画
        heights = [max(4, int(bars[b] * max_h)) for b in range(N_BARS)]

        # --- 主画面 ---
        img = bg.copy()
        d = ImageDraw.Draw(img)

        # --- 辉光层（小图渲染 → 模糊 → 放大 → 叠加）---
        glow_img = Image.new("RGBA", (gw, gh), (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow_img)
        for b in range(N_BARS):
            x0 = (margin + b * (bw + gap)) // 4
            x1 = (margin + b * (bw + gap) + bw) // 4
            h4 = heights[b] // 4
            base4 = base_y // 4
            gd.rounded_rectangle([x0, base4 - h4, x1, base4],
                                 radius=3, fill=(*C_GLOW, 160))
        glow_img = glow_img.filter(ImageFilter.GaussianBlur(radius=6))
        glow_img = glow_img.resize((W, H), Image.LANCZOS)
        img.paste(Image.alpha_composite(img.convert("RGBA"), glow_img).convert("RGB"), (0, 0))
        d = ImageDraw.Draw(img)

        # --- 画柱子主体（用渐变贴图）---
        for b in range(N_BARS):
            x0 = int(margin + b * (bw + gap))
            h = heights[b]
            if h < 3:
                continue
            # 从预计算渐变条裁切对应区域并粘贴
            strip = grad_strip.crop((0, max_h - h, int(bw), max_h))
            img.paste(strip, (x0, base_y - h))

        # --- 柱顶高亮小帽 ---
        for b in range(N_BARS):
            h = heights[b]
            if h < 6:
                continue
            x0 = int(margin + b * (bw + gap))
            x1 = int(x0 + bw)
            d.rounded_rectangle([x0, base_y - h, x1, base_y - h + 4],
                                radius=2, fill=(200, 240, 255))

        # --- 镜面倒影（底部渐隐）---
        refl_h_max = min(int(max_h * 0.28), 80)
        for b in range(N_BARS):
            h = heights[b]
            rh = min(h, refl_h_max)
            if rh < 3:
                continue
            x0 = int(margin + b * (bw + gap))
            x1 = int(x0 + bw)
            # 用颜色从亮到暗的 alpha 渐变条模拟渐隐
            refl_img = Image.new("RGBA", (x1 - x0, rh), (0, 0, 0, 0))
            rd = ImageDraw.Draw(refl_img)
            for row in range(rh):
                a = int(60 * (1 - row / rh))
                rd.line([(0, row), (x1 - x0, row)], fill=(*C_BAR_BRIGHT, a))
            img.paste(Image.alpha_composite(
                img.crop((x0, base_y + 6, x1, base_y + 6 + rh)).convert("RGBA"),
                refl_img).convert("RGB"), (x0, base_y + 6))
            d = ImageDraw.Draw(img)

        # --- 标题 + 进度 ---
        d.text((margin, int(H * 0.07)), title, font=font_big, fill=(180, 220, 255))
        prog = fi / max(1, n_frames - 1)
        d.rounded_rectangle([margin, H - 40, W - margin, H - 34], radius=3, fill=(30, 40, 70))
        d.rounded_rectangle([margin, H - 40, margin + int(prog * total_w), H - 34],
                            radius=3, fill=(79, 195, 247))
        secs = int(fi / FPS)
        d.text((W - margin - 120, H - 64),
               f"{secs // 60:02d}:{secs % 60:02d}", font=font_small, fill=(140, 180, 220))

        proc.stdin.write(img.tobytes())

        if fi % 300 == 0:
            print(f"渲染中 {fi}/{n_frames} 帧  ({100 * fi // n_frames}%)")

    proc.stdin.close()
    proc.wait()
    print("完成 ->", dst)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("用法: python scripts/audio_visualizer.py <输入.mp3> [输出.mp4]")
    inp = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.splitext(inp)[0] + "_viz.mp4"
    render(inp, out)
