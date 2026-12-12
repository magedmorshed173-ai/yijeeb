#!/usr/bin/env python3
"""توليد أيقونات المُشغّل لأندرويد من أيقونات PWA الموجودة (WS-3.1).
- ic_launcher/ic_launcher_round: 48/72/96/144/192 (mdpi→xxxhdpi) من icon-512.png
- ic_launcher_foreground: 108/162/216/324/432 من icon-512-maskable.png
  (الأيقونة القابلة للقناع فيها حزام أمان مدمج — صالحة كطبقة أمامية للتكيفية)
- splash: نسخة من icon-512.png إلى drawable-nodpi
التشغيل: python3 scripts/make-android-icons.py
"""
from PIL import Image, ImageDraw, ImageOps
import os

ROOT = os.path.join(os.path.dirname(__file__), "..")
ICONS = os.path.join(ROOT, "app", "icons")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")

LAUNCHER_DPI = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
FOREGROUND_DPI = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}


def load(path):
    return Image.open(path).convert("RGBA")


def circle_crop(im, size):
    """نسخة دائرية (أيقونة round)."""
    big = im.resize((size * 4, size * 4), Image.LANCZOS)
    mask = Image.new("L", big.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, big.size[0] - 1, big.size[1] - 1), fill=255)
    out = Image.new("RGBA", big.size, (0, 0, 0, 0))
    out.paste(big, (0, 0), mask)
    return out.resize((size, size), Image.LANCZOS)


def main():
    src = load(os.path.join(ICONS, "icon-512.png"))
    maskable = load(os.path.join(ICONS, "icon-512-maskable.png"))

    for dpi, size in LAUNCHER_DPI.items():
        d = os.path.join(RES, f"mipmap-{dpi}")
        os.makedirs(d, exist_ok=True)
        # خلفية صلبة بلون الهوية خلف الأيقونة (أيقونات المُشغّل القديمة لا تفرض شفافية)
        bg = Image.new("RGBA", (size * 4, size * 4), (4, 47, 46, 255))
        fg = src.resize((size * 4, size * 4), Image.LANCZOS)
        bg.alpha_composite(fg)
        bg.resize((size, size), Image.LANCZOS).save(os.path.join(d, "ic_launcher.png"))
        circle_crop(src, size).save(os.path.join(d, "ic_launcher_round.png"))
        print(f"mipmap-{dpi}: ic_launcher {size}px + round")

    for dpi, size in FOREGROUND_DPI.items():
        d = os.path.join(RES, f"mipmap-{dpi}")
        # الطبقة الأمامية: الأيقونة القابلة للقناع متمركزة في 108dp
        fg = ImageOps.pad(maskable.copy(), (size, size), method=Image.LANCZOS)
        fg.save(os.path.join(d, "ic_launcher_foreground.png"))
        print(f"mipmap-{dpi}: ic_launcher_foreground {size}px")

    nodpi = os.path.join(RES, "drawable-nodpi")
    os.makedirs(nodpi, exist_ok=True)
    src.resize((512, 512), Image.LANCZOS).save(os.path.join(nodpi, "splash.png"))
    print("drawable-nodpi/splash.png 512px")
    print("DONE")


if __name__ == "__main__":
    main()
