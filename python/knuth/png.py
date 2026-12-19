"""Render the exact SVG Knuth saved, including its background and crop."""

import os
import subprocess
import sys
from xml.etree import ElementTree


def _render(svg):
    from resvg_py import svg_to_bytes

    # resvg can resolve image paths against the local filesystem. Match
    # the page's inert images, retaining fragment links and inline rasters.
    if "href" in svg:
        root = ElementTree.fromstring(svg)
        changed = False
        for node in root.iter():
            for attr in ("href", "{http://www.w3.org/1999/xlink}href"):
                link = node.get(attr)
                if link is None or link.strip().lower().startswith((
                    "#", "data:image/png;base64,", "data:image/jpeg;base64,",
                    "data:image/jpg;base64,", "data:image/webp;base64,",
                )):
                    continue
                del node.attrib[attr]
                changed = True
        if changed:
            svg = ElementTree.tostring(root, encoding="unicode")

    # Fit inside a square, retaining the aspect ratio. Bound the raster
    # even if a notebook object supplied a very large SVG viewport.
    return bytes(svg_to_bytes(svg_string=svg, width=1600, height=1600, dpi=96))


def figure_png(svg):
    engine = os.environ.get("KNUTH_ENGINE_PYTHON")
    if not engine or engine == sys.executable:
        return _render(svg)
    # A uv document can use a different Python version. Run just this
    # file with the engine's Python and pass the drawing through stdin.
    result = subprocess.run(
        [engine, "-I", __file__], input=svg.encode(), capture_output=True,
    )
    if result.returncode or not result.stdout.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("could not render PNG: " + result.stderr.decode(errors="replace")[-300:])
    return result.stdout


if __name__ == "__main__":
    sys.stdout.buffer.write(_render(sys.stdin.buffer.read().decode()))
