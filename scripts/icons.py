"""Draws the Home Screen icons (site/icon-*.png, site/apple-touch-icon.png) in the terminal theme:
an amber rising price line with a 200-day-average dash over a faint grid, on the page background.
Run once after changing the design: python3 scripts/icons.py (needs Pillow). The PNGs are committed."""
from pathlib import Path
from PIL import Image, ImageDraw

BG, GRID, AMBER, GREY = (11, 11, 13), (34, 34, 38), (233, 184, 78), (141, 141, 146)
SITE = Path(__file__).resolve().parent.parent / 'site'
LINE = [(0.00, 0.70), (0.14, 0.62), (0.26, 0.66), (0.40, 0.48), (0.52, 0.54), (0.66, 0.36), (0.78, 0.40), (1.00, 0.18)]
AVG = [(0.00, 0.74), (0.33, 0.62), (0.66, 0.48), (1.00, 0.33)]


def draw(size, pad):
    k = 4  # draw large, then shrink, for smooth lines
    s = size * k
    im = Image.new('RGB', (s, s), BG)
    d = ImageDraw.Draw(im)
    x0, x1, y0, y1 = pad * s, (1 - pad) * s, pad * s, (1 - pad) * s
    at = lambda p: (x0 + p[0] * (x1 - x0), y0 + p[1] * (y1 - y0))
    for g in (0.25, 0.5, 0.75):
        d.line([at((0, g)), at((1, g))], fill=GRID, width=max(k, s // 160))
    # Dashed average.
    w = max(k, s // 90)
    for a, b in zip(AVG, AVG[1:]):
        (ax, ay), (bx, by) = at(a), at(b)
        n = 7
        for i in range(n):
            t0, t1 = i / n, (i + 0.5) / n
            d.line([(ax + (bx - ax) * t0, ay + (by - ay) * t0), (ax + (bx - ax) * t1, ay + (by - ay) * t1)], fill=GREY, width=w)
    d.line([at(p) for p in LINE], fill=AMBER, width=max(k, s // 28), joint='curve')
    r = s // 30
    ex, ey = at(LINE[-1])
    d.ellipse([ex - r, ey - r, ex + r, ey + r], fill=AMBER)
    return im.resize((size, size), Image.LANCZOS)


if __name__ == '__main__':
    draw(180, 0.16).save(SITE / 'apple-touch-icon.png')
    draw(192, 0.16).save(SITE / 'icon-192.png')
    draw(512, 0.16).save(SITE / 'icon-512.png')
    draw(512, 0.26).save(SITE / 'icon-maskable-512.png')  # inside the maskable safe zone
