"""Safe names and ownership metadata for generated project artifacts."""

import hashlib
import json
import re
import unicodedata


MANIFEST_NAME = ".knuth-artifacts.json"
MANIFEST_VERSION = 1
MAX_FIGURE_NAME_BYTES = 128
WINDOWS_RESERVED_NAMES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def is_safe_figure_name(name):
    """Whether a Python binding is one portable SVG filename component."""
    return bool(
        isinstance(name, str)
        and name
        and not name.startswith("_")
        and name.isidentifier()
        and name == unicodedata.normalize("NFC", name)
        and len(name.encode("utf-8")) <= MAX_FIGURE_NAME_BYTES
        and name.upper() not in WINDOWS_RESERVED_NAMES
    )


# A figure no variable holds is named for its drawing (DESIGN.md): "fig-"
# and the first eight hex digits of its SVG's SHA-256. The same drawing is
# the same bytes (session.py, _figure_svg), so the same name; and no
# variable can be spelled with a hyphen, so it never meets a named one.
_UNNAMED = re.compile(r"fig-[0-9a-f]{8}")
FIGURE_REF = re.compile(r"figs/([^/\\]+)\.svg")


def unnamed_figure_name(svg):
    return "fig-" + hashlib.sha256(svg.encode("utf-8")).hexdigest()[:8]


def is_unnamed_figure_name(name):
    return isinstance(name, str) and _UNNAMED.fullmatch(name) is not None


def is_figure_name(name):
    """Whether figs/<name>.svg is a file Knuth writes: a figure a variable
    names, or an unnamed one's."""
    return is_unnamed_figure_name(name) or is_safe_figure_name(name)


def figure_refs(lines):
    """The figs/<name>.svg paths among a cell's output text lines, in order."""
    refs = []
    for line in lines:
        match = FIGURE_REF.fullmatch(line.strip())
        if match and is_figure_name(match.group(1)):
            refs.append(line.strip())
    return refs


def figure_path(name, extension="svg"):
    if not is_figure_name(name):
        raise ValueError(f"unsafe figure artifact name: {name!r}")
    if extension not in ("svg", "png"):
        raise ValueError(f"unsupported figure format: {extension!r}")
    return f"figs/{name}.{extension}"


def manifest_text(names, pngs=()):
    paths = sorted(figure_path(name) for name in names)
    manifest = {"version": MANIFEST_VERSION, "figures": paths}
    if pngs:
        manifest["pngs"] = sorted(figure_path(name, "png") for name in pngs)
    return json.dumps(
        manifest,
        indent=2,
        ensure_ascii=False,
    ) + "\n"


def _manifest_names(paths, extension):
    if not isinstance(paths, list):
        raise ValueError("invalid figure list")
    names = set()
    for path in paths:
        if not isinstance(path, str):
            raise ValueError("invalid figure path")
        name = path.removeprefix("figs/").removesuffix("." + extension)
        if path != figure_path(name, extension):
            raise ValueError("invalid figure path")
        names.add(name)
    return names


def owned_figures(raw):
    """Return the two sets separately. An old SVG never implies ownership
    of a PNG with the same stem."""
    try:
        data = json.loads(raw)
        if isinstance(data, dict) and data.get("version") == MANIFEST_VERSION:
            names = _manifest_names(data.get("figures"), "svg")
            companions = _manifest_names(data.get("pngs", []), "png")
            if companions <= names:
                return names, companions
    except (TypeError, ValueError):
        pass
    return set(), set()


def owned_figure_names(raw):
    return owned_figures(raw)[0]
