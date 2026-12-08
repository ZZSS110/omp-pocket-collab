#!/usr/bin/env python3
"""Regenerate the committed 1024 px Expo artwork. Requires Inkscape and Pillow."""
from copy import deepcopy
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
from xml.etree import ElementTree as ET

from PIL import Image

HERE = Path(__file__).resolve().parent
ET.register_namespace("", "http://www.w3.org/2000/svg")


def export(folder: Path, name: str, *, include_mark=True, include_field=True,
           monochrome=False, legacy_crop=False):
    root = deepcopy(ET.parse(HERE / "mark.svg").getroot())
    if not include_field:
        root.remove(root.find("./*[@id='field']"))
    if not include_mark:
        root.remove(root.find("./*[@id='mark']"))
    if monochrome:
        for element in root.iter():
            if element.tag.endswith("}path"):
                element.set("fill", "#FFFFFF")
    if legacy_crop:
        root.set("viewBox", "18 18 72 72")  # adaptive icon's nominal visible viewport
    source = folder / (name + ".svg")
    ET.ElementTree(root).write(source, encoding="utf-8", xml_declaration=True)
    tmp = folder / (name + ".png")
    run(["inkscape", str(source), "--export-width=2048", "--export-height=2048",
         "--export-filename=" + str(tmp)], check=True)
    with Image.open(tmp) as image:
        mode = "RGB" if include_field else "RGBA"
        out = image.convert(mode).resize((1024, 1024), Image.Resampling.LANCZOS)
    if monochrome:
        # Launchers use alpha as a stencil, including the cutout terminal prompt.
        alpha = out.getchannel("A")
        out = Image.new("RGBA", out.size, "#FFFFFF")
        out.putalpha(alpha)
    out.save(HERE / (name + ".png"), optimize=True)


if __name__ == "__main__":
    with TemporaryDirectory() as temp:
        folder = Path(temp)
        export(folder, "icon", legacy_crop=True)
        export(folder, "adaptive-foreground", include_field=False)
        export(folder, "adaptive-background", include_mark=False)
        export(folder, "adaptive-monochrome", include_field=False, monochrome=True)
