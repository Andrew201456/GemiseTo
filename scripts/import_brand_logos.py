"""Import the station identification logos from the published SEEPE member-logo sheet.

Source: SEEPE, 2012, final page of the safe operation of fuel stations booklet.
Logos are third-party trademarks and are not licensed by this repository.
Review permitted use/current brand guidelines before public/commercial release.
This is a manual/build-time import only, never a request from app users.
"""
from io import BytesIO
from pathlib import Path
import urllib.request
import fitz
from PIL import Image, ImageChops

URL = "https://www.seepe.gr/wp-content/uploads/2020/05/%CE%95%CE%93%CE%A7%CE%95%CE%99%CE%A1%CE%99%CE%94%CE%99%CE%9F-%CE%91%CE%A3%CE%A6%CE%91%CE%9B%CE%9F%CE%A5%CE%A3-%CE%9B%CE%95%CE%99%CE%A4%CE%9F%CE%A5%CE%A1%CE%93%CE%99%CE%91%CE%A3-%CE%A0%CE%A1%CE%91%CE%A4%CE%97%CE%A1%CE%99%CE%A9%CE%9D-2012.pdf"
RECTS = {
  "avin": [
    130,
    523,
    285,
    586
  ],
  "aegean": [
    342,
    495,
    500,
    609
  ],
  "bp": [
    578,
    476,
    698,
    633
  ],
  "cyclon": [
    362,
    666,
    500,
    790
  ],
  "eko": [
    572,
    663,
    697,
    802
  ],
  "elinoil": [
    145,
    853,
    281,
    949
  ],
  "eteka": [
    338,
    828,
    505,
    981
  ],
  "jetoil": [
    555,
    832,
    699,
    979
  ],
  "revoil": [
    139,
    1007,
    317,
    1136
  ],
  "shell": [
    365,
    1023,
    479,
    1130
  ]
}
OUT = Path("public/brand-logos")
with urllib.request.urlopen(URL, timeout=30) as response:
    raw = response.read(15_000_001)
if len(raw) > 15_000_000 or not raw.startswith(b"%PDF"):
    raise RuntimeError("Not the expected PDF")
doc = fitz.open(stream=raw, filetype="pdf")
if len(doc) != 16:
    raise RuntimeError("Unexpected document length; review source")
page = doc[15]
if not 0.69 < page.rect.width / page.rect.height < 0.72:
    raise RuntimeError("Unexpected logo sheet proportions")
OUT.mkdir(parents=True, exist_ok=True)
images = {}
for slug, (x0, y0, x1, y1) in RECTS.items():
    clip = fitz.Rect(x0 * page.rect.width/840, y0 * page.rect.height/1191,
                     x1 * page.rect.width/840, y1 * page.rect.height/1191)
    pix = page.get_pixmap(matrix=fitz.Matrix(3,3), clip=clip, alpha=False, colorspace=fitz.csRGB)
    image = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    diff = ImageChops.difference(image, Image.new("RGB", image.size, "white")).convert("L")
    bounds = diff.point(lambda p: 255 if p > 25 else 0).getbbox()
    if not bounds:
        raise RuntimeError(f"No visible logo found: {slug}")
    image = image.crop(bounds)
    if len(image.getcolors(maxcolors=1000000) or []) < 12:
        raise RuntimeError(f"Unexpected image: {slug}")
    image.thumbnail((152,152),Image.Resampling.LANCZOS)
    canvas = Image.new("RGB",(160,160),"white")
    canvas.paste(image,((160-image.width)//2,(160-image.height)//2))
    images[slug] = canvas
for slug, image in images.items():
    image.save(OUT/f"{slug}.png", optimize=True)
    print(f"Imported {slug}.png (160 x 160)")
