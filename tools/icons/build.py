"""Build GPC Check's icons from the Global Privacy Control mark.

The mark (gpc-mark.svg) belongs to the Global Privacy Control project and is
used with its permission. It is not covered by this repository's MIT license.
The mark is drawn as-is: white on GPC green, never recolored, cropped or
covered. The status dot sits in the tile's corner with a gap around it, and the
build fails if the dot would touch the mark.

Run from the repo root (needs Pillow and numpy):

    python3 tools/icons/build.py

It writes extension/icons/ (store and toolbar icons), the Xcode AppIcon set and
the app window's Icon.png. Then copy extension/ to the Xcode Resources folder
(tools/sync-xcode.sh) and rebuild Firefox (node tools/build-firefox.js).
"""

import json
import os
import re

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
EXT_ICONS = os.path.join(ROOT, "extension", "icons")
APP = os.path.join(ROOT, "xcode", "GPC Check", "GPC Check")
APPICON = os.path.join(APP, "Assets.xcassets", "AppIcon.appiconset")

GREEN_TOP, GREEN_BOTTOM = (0x0A, 0x9C, 0x6B), (0x04, 0x70, 0x4C)  # around GPC green #058A5E
DOTS = {"honored": (0x27, 0xAE, 0x60), "not-honored": (0xF3, 0x9C, 0x12), "unknown": (0x95, 0xA5, 0xA6)}
OFF_ALPHA = 0.4
SS = 8  # supersampling factor

# ---------------- the mark: SVG path -> polygons ----------------

def load_mark():
    svg = open(os.path.join(HERE, "gpc-mark.svg")).read()
    vb = [float(v) for v in re.search(r'viewBox="([^"]+)"', svg).group(1).split()]
    d = re.search(r' d="([^"]+)"', svg).group(1)
    return parse_path(d), vb[2], vb[3]


def parse_path(d):
    """Relative/absolute m, l, h, v, c, z only (all the mark uses)."""
    toks = re.findall(r"[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?", d)
    polys, cur, x, y, sx, sy, i, cmd = [], [], 0.0, 0.0, 0.0, 0.0, 0, None

    def num():
        nonlocal i
        v = float(toks[i]); i += 1
        return v

    while i < len(toks):
        if toks[i].isalpha():
            cmd = toks[i]; i += 1
            if cmd in "zZ":
                if cur: polys.append(cur)
                cur, x, y = [], sx, sy
                continue
        rel = cmd.islower()
        c = cmd.lower()
        if c == "m":
            dx, dy = num(), num()
            if cur: polys.append(cur)
            x, y = (x + dx, y + dy) if rel else (dx, dy)
            sx, sy, cur = x, y, [(x, y)]
            cmd = "l" if rel else "L"  # extra pairs after m are lineto
        elif c == "l":
            dx, dy = num(), num()
            x, y = (x + dx, y + dy) if rel else (dx, dy); cur.append((x, y))
        elif c == "h":
            v = num(); x = x + v if rel else v; cur.append((x, y))
        elif c == "v":
            v = num(); y = y + v if rel else v; cur.append((x, y))
        elif c == "c":
            p = [num() for _ in range(6)]
            if rel: p = [p[0] + x, p[1] + y, p[2] + x, p[3] + y, p[4] + x, p[5] + y]
            x0, y0 = x, y
            for k in range(1, 17):
                t = k / 16; u = 1 - t
                cur.append((u**3 * x0 + 3 * u * u * t * p[0] + 3 * u * t * t * p[2] + t**3 * p[4],
                            u**3 * y0 + 3 * u * u * t * p[1] + 3 * u * t * t * p[3] + t**3 * p[5]))
            x, y = p[4], p[5]
        else:
            raise ValueError(f"unsupported path command {cmd}")
    if cur: polys.append(cur)
    return polys


MARK, MARK_W, MARK_H = load_mark()


def mark_mask(W, H, box):
    """Even-odd fill of the mark into a W x H bool array, scaled into box (x0, y0, height)."""
    x0, y0, h = box
    s = h / MARK_H
    out = np.zeros((H, W), bool)
    for poly in MARK:
        m = Image.new("1", (W, H), 0)
        ImageDraw.Draw(m).polygon([(x0 + px * s, y0 + py * s) for px, py in poly], fill=1)
        out ^= np.array(m, bool)
    return out

# ---------------- drawing helpers (all at supersampled size) ----------------

def rounded(W, box, radius):
    m = Image.new("L", (W, W), 0)
    ImageDraw.Draw(m).rounded_rectangle(box, radius=radius, fill=255)
    return np.array(m) / 255.0


def disc(W, cx, cy, r):
    Y, X = np.mgrid[:W, :W] + 0.5
    return (np.hypot(X - cx, Y - cy) <= r).astype(float)


def gradient(W, y0, y1):
    t = np.clip((np.arange(W) + 0.5 - y0) / max(y1 - y0, 1), 0, 1)[:, None, None]
    return (1 - t) * np.array(GREEN_TOP, float) + t * np.array(GREEN_BOTTOM, float) * np.ones((1, W, 1))


def compose(W, tile_a, tile_y, mark, dot=None, alpha=1.0):
    rgb = gradient(W, *tile_y)
    a = tile_a.copy()
    rgb[mark] = 255
    if dot is not None:
        dmask, gap, color = dot
        a = a * (1 - gap)          # transparent gap around the dot
        rgb[dmask > 0] = color
        a = np.maximum(a, dmask)
    img = np.dstack([rgb, a * 255 * alpha]).clip(0, 255).astype(np.uint8)
    return Image.fromarray(img, "RGBA")


def shrink(img, size):
    return img.resize((size, size), Image.LANCZOS)

# ---------------- icon layouts ----------------

def tile_icon(size, mark_frac=0.62, margin=0.04):
    """Extension icon (Safari settings, Firefox add-ons): green tile, white mark."""
    W = size * SS if size < 256 else 1024 * 2
    m0, m1 = W * margin, W * (1 - margin)
    t = m1 - m0
    h = t * mark_frac
    mark = mark_mask(W, W, (W / 2 - h * MARK_W / MARK_H / 2, W / 2 - h / 2, h))
    img = compose(W, rounded(W, (m0, m0, m1, m1), t * 0.225), (m0, m1), mark)
    return shrink(img, size)


def toolbar_icon(size, state):
    """Toolbar icon: tile in the top-left, status dot in the bottom-right corner."""
    W = size * SS
    t = W * 0.86                     # tile side
    r, gap = W * 0.19, W * 0.055     # dot radius, gap around it
    cx = cy = W - r
    h = t * 0.66                     # largest that keeps the dot clear of the mark, with margin
    mx, my = t / 2 - h * MARK_W / MARK_H / 2, t / 2 - h / 2
    mark = mark_mask(W, W, (mx, my, h))
    tile = rounded(W, (0, 0, t, t), t * 0.22)
    if state == "off":
        return shrink(compose(W, tile, (0, t), mark, alpha=OFF_ALPHA), size)
    gapm = disc(W, cx, cy, r + gap)
    if (gapm[mark] > 0).any():
        raise SystemExit(f"status dot would touch the GPC mark at {size}px")
    return shrink(compose(W, tile, (0, t), mark, dot=(disc(W, cx, cy, r), gapm, DOTS[state])), size)


def app_icon():
    """macOS app icon, 1024 master: Apple's 824 body with a soft shadow."""
    S, body = 1024, 824
    W = S * 2
    o, b = (S - body) / 2 * 2, body * 2
    tile = rounded(W, (o, o, o + b, o + b), b * 0.225)
    h = b * 0.60
    mark = mark_mask(W, W, (W / 2 - h * MARK_W / MARK_H / 2, W / 2 - h / 2, h))
    fg = compose(W, tile, (o, o + b), mark)
    sh = Image.fromarray((tile * 255 * 0.30).astype(np.uint8), "L").filter(ImageFilter.GaussianBlur(20))
    shadow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    shadow.putalpha(sh)
    shadow = shadow.transform((W, W), Image.AFFINE, (1, 0, 0, 0, 1, -24))
    out = Image.alpha_composite(shadow, fg)
    return out.resize((S, S), Image.LANCZOS)

# ---------------- write everything ----------------

def main():
    os.makedirs(os.path.join(EXT_ICONS, "toolbar"), exist_ok=True)
    for s in (16, 32, 48, 96, 128, 256, 512):
        tile_icon(s).save(os.path.join(EXT_ICONS, f"icon-{s}.png"), optimize=True)
    for state in ("honored", "not-honored", "unknown", "off"):
        for s in (16, 19, 32, 38):
            toolbar_icon(s, state).save(os.path.join(EXT_ICONS, "toolbar", f"{state}-{s}.png"), optimize=True)

    master = app_icon()
    images = []
    for pt in (16, 32, 128, 256, 512):
        for sc in (1, 2):
            px = pt * sc
            fn = f"icon_{pt}x{pt}{'@2x' if sc == 2 else ''}.png"
            master.resize((px, px), Image.LANCZOS).save(os.path.join(APPICON, fn), optimize=True)
            images.append({"idiom": "mac", "size": f"{pt}x{pt}", "scale": f"{sc}x", "filename": fn})
    with open(os.path.join(APPICON, "Contents.json"), "w") as f:
        json.dump({"images": images, "info": {"author": "xcode", "version": 1}}, f, indent=2)
        f.write("\n")
    master.resize((128, 128), Image.LANCZOS).save(os.path.join(APP, "Resources", "Icon.png"), optimize=True)
    print("icons written: extension/icons, AppIcon.appiconset, Resources/Icon.png")


if __name__ == "__main__":
    main()
