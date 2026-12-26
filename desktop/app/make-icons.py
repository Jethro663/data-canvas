"""Cuts every icon size from the drawing in icon.png. Run it again when the drawing changes:

    python3 desktop/app/make-icons.py      (needs Pillow: pip install pillow)

Small icons show only the letters J D C, taken from the drawing as they are: at that
size the words around them turn into grey smudges. FULL_FROM is the first size, in
points, that shows the whole drawing.
"""
from pathlib import Path
import struct
from io import BytesIO
from PIL import Image, ImageChops, ImageDraw

FULL_FROM = 64
# One point inside each letter of the drawing. New drawing, new points.
LETTERS = [(265, 400), (440, 400), (690, 560)]
MARGIN = 30  # empty space beside the letters, in pixels of the drawing

APP = Path(__file__).resolve().parent
ICONS = APP / "icons"
PUBLIC = APP.parent.parent / "public"

full = Image.open(APP / "icon.png").convert("RGB")
paper = full.getpixel((200, 350))  # the background color

# White where something is drawn, then fill the three letters with grey to tell them from the rest.
ink = ImageChops.difference(full, Image.new("RGB", full.size, paper)).convert("L").point(lambda v: 255 if v else 0)
for point in LETTERS:
    assert ink.getpixel(point), f"no letter at {point}"
    ImageDraw.floodfill(ink, point, 128)
mask = ink.point(lambda v: 255 if v == 128 else 0)
box = mask.getbbox()
width, height = box[2] - box[0], box[3] - box[1]
side = max(width, height) + 2 * MARGIN
letters = Image.new("RGB", (side, side), paper)
letters.paste(full.crop(box), ((side - width) // 2, (side - height) // 2), mask.crop(box))


def icon(points, scale=1):
    """The icon for a size on screen; scale 2 is the same size on a high-density screen."""
    size = points * scale
    return (full if points >= FULL_FROM else letters).resize((size, size), Image.Resampling.LANCZOS).convert("RGBA")


def png(image):
    out = BytesIO()
    image.save(out, "PNG", optimize=True)
    return out.getvalue()


def ico(path, sizes):
    images = [icon(s) for s in sizes]
    images[-1].save(path, sizes=[(s, s) for s in sizes], append_images=images[:-1])


for s in (32, 48, 64, 128):
    (ICONS / f"{s}x{s}.png").write_bytes(png(icon(s)))
(ICONS / "128x128@2x.png").write_bytes(png(icon(128, 2)))
ico(ICONS / "icon.ico", (16, 24, 32, 48, 64, 256))

# macOS: a list of PNG files, each behind a four-letter name for its size.
MAC = [("icp4", 16, 1), ("ic11", 16, 2), ("icp5", 32, 1), ("ic12", 32, 2), ("ic07", 128, 1),
       ("ic13", 128, 2), ("ic08", 256, 1), ("ic14", 256, 2), ("ic09", 512, 1), ("ic10", 512, 2)]
parts = b"".join(name.encode() + struct.pack(">I", len(data) + 8) + data
                 for name, points, scale in MAC for data in [png(icon(points, scale))])
(ICONS / "icon.icns").write_bytes(b"icns" + struct.pack(">I", len(parts) + 8) + parts)

ico(PUBLIC / "favicon.ico", (16, 32, 48))  # the browser tab
(PUBLIC / "logo.png").write_bytes(png(icon(32, 2)))  # beside the name in the title bar
