#!/usr/bin/env python3
"""Generates every raster/SVG file of the Voxely logo from one definition.

Writes into web/public:
  favicon.svg             browser tab icon, dots follow light/dark mode
  favicon.ico             transparent PNG fallback (gray dots)
  icon_{192,512}.png      manifest "any" icons (transparent, used for the Android splash)
  logo_{512,192,180,167}.png, logo.png
                          opaque app icons (maskable / apple-touch-icon)
  splash/*.png            iOS startup images per device size, light and dark
and rewrites the <!-- splash:start --> ... <!-- splash:end --> block in web/index.html.

Keep the mark in sync with src/components/ui/Logo.tsx.
Needs rsvg-convert. Run: python3 web/scripts/gen-logo-assets.py
"""
import os
import re
import subprocess
import tempfile

WEB = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(WEB, "public")
RED = "#EB5D63"

DOTS = [(45, 24), (42.19, 34.5), (34.5, 42.19), (24, 45), (13.5, 42.19), (5.81, 34.5),
        (3, 24), (5.81, 13.5), (13.5, 5.81), (24, 3), (34.5, 5.81), (42.19, 13.5)]
BARS = [(13.5, 10), (18.75, 20), (24, 28), (29.25, 16), (34.5, 10)]  # (center x, height)
BAR_W = 3.8

# App theme (src/styles/app.css, dark-mode.css)
LIGHT = {"bg": "#F7F7F7", "dots": "#222222", "dots_opacity": 0.55}
DARK = {"bg": "#121212", "dots": "#DEDEDE", "dots_opacity": 0.55}

# iOS devices, portrait: (CSS width, CSS height, pixel ratio)
DEVICES = [
    (320, 568, 2),   # iPhone SE (1st gen)
    (375, 667, 2),   # iPhone 8, SE (2nd/3rd gen)
    (414, 736, 3),   # iPhone 8 Plus
    (375, 812, 3),   # iPhone X, XS, 11 Pro, 12/13 mini
    (414, 896, 2),   # iPhone XR, 11
    (414, 896, 3),   # iPhone XS Max, 11 Pro Max
    (390, 844, 3),   # iPhone 12, 13, 14, 16e
    (428, 926, 3),   # iPhone 12/13 Pro Max, 14 Plus
    (393, 852, 3),   # iPhone 14 Pro, 15, 15 Pro, 16
    (430, 932, 3),   # iPhone 14 Pro Max, 15 Plus/Pro Max, 16 Plus
    (402, 874, 3),   # iPhone 16 Pro, 17, 17 Pro
    (420, 912, 3),   # iPhone Air
    (440, 956, 3),   # iPhone 16 Pro Max, 17 Pro Max
    (744, 1133, 2),  # iPad mini (6th gen+)
    (768, 1024, 2),  # iPad 9.7"
    (810, 1080, 2),  # iPad 10.2"
    (820, 1180, 2),  # iPad 10.9", Air 4/5
    (834, 1112, 2),  # iPad Air 3, Pro 10.5"
    (834, 1194, 2),  # iPad Pro 11"
    (834, 1210, 2),  # iPad Pro 11" (M4)
    (1024, 1366, 2), # iPad Pro 12.9"
    (1032, 1376, 2), # iPad Pro 13" (M4)
]
SPLASH_LOGO_CSS_PX = 120


def mark(dots, opacity):
    d = "".join(f'<circle cx="{x}" cy="{y}" r="1.8"/>' for x, y in DOTS)
    b = "".join(f'<rect x="{x - BAR_W / 2:.2f}" y="{24 - h / 2}" width="{BAR_W}" height="{h}" rx="{BAR_W / 2}"/>'
                for x, h in BARS)
    return f'<g fill="{dots}" fill-opacity="{opacity}">{d}</g><g fill="{RED}">{b}</g>'


def render(svg, w, h, out):
    with tempfile.NamedTemporaryFile("w", suffix=".svg", delete=False) as f:
        f.write(svg)
    try:
        subprocess.run(["rsvg-convert", "-w", str(w), "-h", str(h), f.name, "-o", out], check=True)
    finally:
        os.unlink(f.name)


def main():
    svg48 = lambda body: f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">{body}</svg>'

    # Browser tab favicon, adapts to the system theme.
    with open(os.path.join(PUBLIC, "favicon.svg"), "w") as f:
        f.write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><style>.h{fill:#222;fill-opacity:.55}'
                '@media (prefers-color-scheme:dark){.h{fill:#EDEDED}}</style>'
                + mark("x", 1).replace('<g fill="x" fill-opacity="1">', '<g class="h">', 1) + "</svg>\n")

    transparent = svg48(mark("#8A8A8A", 1))
    render(transparent, 192, 192, os.path.join(PUBLIC, "favicon.ico"))
    for n in (192, 512):
        render(transparent, n, n, os.path.join(PUBLIC, f"icon_{n}x{n}.png"))

    # Opaque app icon; the mark stays inside the maskable safe zone.
    app = svg48('<rect width="48" height="48" fill="#FFFFFF"/>'
                '<g transform="translate(24 24) scale(0.74) translate(-24 -24)">' + mark("#222222", 0.55) + "</g>")
    for n in (512, 192, 180, 167):
        render(app, n, n, os.path.join(PUBLIC, f"logo_{n}x{n}.png"))
    render(app, 2048, 2048, os.path.join(PUBLIC, "logo.png"))

    # iOS startup images.
    splash_dir = os.path.join(PUBLIC, "splash")
    os.makedirs(splash_dir, exist_ok=True)
    for old in os.listdir(splash_dir):
        if old.endswith(".png"):
            os.unlink(os.path.join(splash_dir, old))
    links = []
    for w, h, r in DEVICES:
        pw, ph = w * r, h * r
        size = SPLASH_LOGO_CSS_PX * r
        for name, theme in (("light", LIGHT), ("dark", DARK)):
            s = size / 48
            svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{pw}" height="{ph}" viewBox="0 0 {pw} {ph}">'
                   f'<rect width="{pw}" height="{ph}" fill="{theme["bg"]}"/>'
                   f'<g transform="translate({(pw - size) / 2} {(ph - size) / 2}) scale({s})">'
                   f'{mark(theme["dots"], theme["dots_opacity"])}</g></svg>')
            fname = f"splash-{pw}x{ph}-{name}.png"
            render(svg, pw, ph, os.path.join(splash_dir, fname))
            links.append(f'  <link rel="apple-touch-startup-image" href="/splash/{fname}" media="(device-width: {w}px) '
                         f'and (device-height: {h}px) and (-webkit-device-pixel-ratio: {r}) and (orientation: portrait) '
                         f'and (prefers-color-scheme: {name})">')

    index = os.path.join(WEB, "index.html")
    html = open(index).read()
    block = "  <!-- splash:start (generated by scripts/gen-logo-assets.py) -->\n" + "\n".join(links) + "\n  <!-- splash:end -->"
    html, n = re.subn(r"  <!-- splash:start[^\n]*-->\n.*?  <!-- splash:end -->", lambda _: block, html, flags=re.S)
    if n == 0:
        html = html.replace('  <link rel="manifest"', block + '\n  <link rel="manifest"', 1)
    open(index, "w").write(html)
    print(f"wrote icons and {len(links)} splash images")


if __name__ == "__main__":
    main()
