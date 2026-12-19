"""Percent-format parity and full reproducibility-runner scenarios."""

import json
import os
import subprocess
import sys
import venv
from pathlib import Path

import pytest
from PIL import Image

import knuth.contract as contract
import knuth.runner as runner
from knuth.artifacts import MANIFEST_NAME, owned_figure_names, unnamed_figure_name
from knuth.percent import (
    Cell,
    Document,
    parse_document,
    scratch_code,
    serialize_document,
    set_scratch_code,
)
from knuth.runner import run_file

REPO = Path(__file__).resolve().parents[2]
CORPUS = REPO / "src" / "format" / "corpus"


def test_corpus_parity():
    files = sorted(CORPUS.glob("*.py"))
    assert files, f"corpus not found at {CORPUS}"
    for f in files:
        # newline="" keeps \r\n literal — the bytes the browser sees, not
        # universal-newline translation.
        with f.open(newline="") as stream:
            text = stream.read()
        assert serialize_document(parse_document(text)) == text, f"round-trip: {f.name}"
    for text in ["", "\n", "x = 1", "# %%"]:
        assert serialize_document(parse_document(text)) == text, repr(text)
    print(f"percent port: round-trip parity on {len(files)} corpus files")


def test_svg_expression_writes_a_stable_figure_receipt(tmp_path):
    svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>'
    document = tmp_path / "drawing.py"
    source = (
        "# %%\nclass Drawing:\n"
        f"    def _repr_svg_(self): return {svg!r}\n"
        "    def __repr__(self): raise AssertionError()\n"
        "# %%\nprint('circle')\nDrawing()\n"
    )
    document.write_text(source)
    ref = f"figs/{unnamed_figure_name(svg)}.svg"
    for _ in range(2):
        assert run_file(document) == 0
        assert document.read_text() == source + f"#-> circle\n#-> {ref}\n"
        assert (tmp_path / ref).read_text() == svg
        with Image.open((tmp_path / ref).with_suffix(".png")) as png:
            assert png.format == "PNG" and png.getbbox()


def test_crlf_documents_are_canonicalized_to_lf(tmp_path):
    # DECIDED (DESIGN.md): everything knuth run writes is LF. A CRLF file
    # is canonicalized wholesale on its first receipt rewrite — one
    # line-ending diff on first run, byte-stable ever after.
    doc_path = tmp_path / "windows.py"
    doc_path.write_bytes(b"# %%\r\nprint('hi')\r\n")
    quiet = lambda *_: None
    assert run_file(doc_path, echo=quiet) == 0
    after = doc_path.read_bytes()
    assert b"\r" not in after, "canonicalized to LF"
    assert b"#-> hi" in after, after
    assert run_file(doc_path, echo=quiet) == 0
    assert doc_path.read_bytes() == after, "second run must be byte-stable"


def test_corpus_structure_parity():
    # The same expectations src/format/round-trip.test.ts asserts against
    # percent.ts: the two parsers must agree on structure, not just on
    # round-tripping (the CRLF divergence hid in exactly that gap).
    expected = json.loads((CORPUS.parent / "corpus-structure.json").read_text())
    files = sorted(CORPUS.glob("*.py"))
    assert sorted(expected) == [f.name for f in files]
    for f in files:
        with f.open(newline="") as stream:
            doc = parse_document(stream.read())
        signature = {
            "preamble": len(doc.preamble),
            "trailingNewline": doc.trailing_newline,
            "cells": [
                {
                    "kind": c.kind,
                    "marker": c.marker,
                    "source": len(c.source),
                    "output": len(c.output),
                    "trailing": len(c.trailing),
                }
                for c in doc.cells
            ],
        }
        assert signature == expected[f.name], f.name


def test_corpus_crlf_structure():
    # Same structural reading as round-trip.test.ts asserts: CRLF endings
    # still delimit cells, in both implementations.
    with (CORPUS / "crlf.py").open(newline="") as stream:
        doc = parse_document(stream.read())
    assert len(doc.preamble) == 2
    assert [c.kind for c in doc.cells] == ["program", "text", "scratch"]
    assert len(doc.cells[0].output) == 1


def test_corpus_scratch_structure():
    # Same structural reading as round-trip.test.ts asserts: a commented
    # ("#|") scratch body decodes to its original code, "#|"-looking lines
    # inside the code included.
    with (CORPUS / "scratch.py").open(newline="") as stream:
        doc = parse_document(stream.read())
    assert [c.kind for c in doc.cells] == ["text", "program", "scratch"]
    scratch = doc.cells[2]
    assert scratch.output == ["#-> 84"]
    assert scratch_code(scratch) == (
        "probe = x * 2\n\n#| looks like a marker but is just code"
    )


def test_scratch_code_round_trip():
    cell = Cell(kind="scratch", marker="# %% scratch")
    set_scratch_code(cell, "a = 1\n\nb = 2")
    assert cell.source == ["#| a = 1", "#|", "#| b = 2"]
    assert scratch_code(cell) == "a = 1\n\nb = 2"


def test_scratch_code_legacy_passthrough():
    # A line without the "#| " prefix (legacy bare-code scratch) passes
    # through decode unchanged.
    cell = Cell(kind="scratch", marker="# %% scratch", source=["x * 2", "", "y = 3"])
    assert scratch_code(cell) == "x * 2\n\ny = 3"


def test_scratch_code_with_pipe_in_code():
    # Code that itself looks like "#|" round-trips: encode prepends its own
    # prefix, decode strips exactly one, so the code text comes back whole.
    cell = Cell(kind="scratch", marker="# %% scratch")
    set_scratch_code(cell, "#| not a marker\nreal_code = 1")
    assert cell.source == ["#| #| not a marker", "#| real_code = 1"]
    assert scratch_code(cell) == "#| not a marker\nreal_code = 1"


def test_set_scratch_code_empty_clears_source():
    cell = Cell(kind="scratch", marker="# %% scratch", source=["#| leftover"])
    set_scratch_code(cell, "")
    assert cell.source == []


def test_legacy_scratch_body_is_canonicalized_by_run(tmp_path):
    # DECIDED: the same rewrite that lays down receipts also canonicalizes
    # every scratch cell's body to its commented "#|" form — same doctrine
    # as the CRLF canonicalization above.
    doc_path = tmp_path / "legacy.py"
    doc_path.write_text(
        "# %%\n"
        "x = 1\n"
        "print(x)\n"
        "\n"
        "# %% scratch\n"
        "x * 2\n"
        "#-> stale scratch receipt\n"
    )
    quiet = lambda *_: None
    assert run_file(doc_path, echo=quiet) == 0
    after = doc_path.read_text()
    doc = parse_document(after)
    program, scratch = doc.cells
    assert program.output == ["#-> 1"], program.output
    assert scratch.source == ["#| x * 2"], scratch.source
    assert scratch.output == ["#-> stale scratch receipt"], scratch.output

    # Idempotence: a second run reproduces the same bytes (the body is
    # already in "#|" form, so decode-then-encode is a no-op).
    assert run_file(doc_path, echo=quiet) == 0
    assert doc_path.read_text() == after, "second run must be byte-stable"


def test_scratch_body_does_not_execute_under_plain_python(tmp_path):
    # The whole point of the "#|" convention: `python file.py` runs the
    # program cells but never the scratch body.
    marker_file = tmp_path / "scratch_ran.txt"
    program = Cell(kind="program", marker="# %%", source=["print('program ran')"])
    scratch = Cell(kind="scratch", marker="# %% scratch")
    set_scratch_code(scratch, f"open({str(marker_file)!r}, 'w').write('scratch ran')")
    doc = Document(cells=[program, scratch])
    doc_path = tmp_path / "plain.py"
    doc_path.write_text(serialize_document(doc))

    result = subprocess.run(
        [sys.executable, str(doc_path)], capture_output=True, text=True
    )
    assert result.returncode == 0, result.stderr
    assert "program ran" in result.stdout
    assert not marker_file.exists(), "scratch body executed under plain python"


DOC = """\
# %% [markdown]
# # Demo analysis

# %%
with open('data.csv') as f:
    total = sum(int(line) for line in f)

# %% scratch
total * 2
#-> stale scratch receipt stays

# %%
print('total is', total)
total

# %%
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
fig, ax = plt.subplots()
ax.plot([1, 2], [1, total])
"""

BROKEN = """\
# %%
x = 1

# %%
raise RuntimeError('boom')

# %%
y = 2
#-> receipt from an older run
"""


def test_runner(tmp_path):
    (tmp_path / "data.csv").write_text("1\n2\n3\n")
    doc_path = tmp_path / "analysis.py"
    doc_path.write_text(DOC)

    quiet = lambda *_: None
    assert run_file(doc_path, echo=quiet) == 0

    after = doc_path.read_text()
    doc = parse_document(after)
    kinds = [c.kind for c in doc.cells]
    assert kinds == ["text", "program", "scratch", "program", "program"], kinds
    assert doc.cells[1].output == [], "assignment-only cell has no output"
    assert doc.cells[2].output == ["#-> stale scratch receipt stays"], doc.cells[2].output
    assert doc.cells[3].output == ["#-> total is 6", "#-> 6"], doc.cells[3].output
    # Figure receipt: the cell that bound fig references its path.
    assert doc.cells[4].output[-1] == "#-> figs/fig.svg", doc.cells[4].output

    values = json.loads((tmp_path / "values.json").read_text())
    assert values["total"] == 6, values
    assert (tmp_path / "figs" / "fig.svg").exists()
    assert "<svg" in (tmp_path / "figs" / "fig.svg").read_text()
    assert not (tmp_path / "figs" / "ax.svg").exists(), "one canonical file per figure"

    # Idempotence: a second run reproduces the same bytes, figures included.
    figure = (tmp_path / "figs" / "fig.svg").read_bytes()
    assert run_file(doc_path, echo=quiet) == 0
    assert doc_path.read_text() == after, "second run must be byte-stable"
    assert (tmp_path / "figs" / "fig.svg").read_bytes() == figure, "an unchanged figure's file must be too"

    # Failure: stops at the error, writes the traceback receipt, leaves
    # later receipts and the previous contract untouched.
    broken_path = tmp_path / "broken.py"
    broken_path.write_text(BROKEN)
    contract_before = (tmp_path / "values.json").read_text()
    assert run_file(broken_path, echo=quiet) == 1
    doc = parse_document(broken_path.read_text())
    assert any("RuntimeError: boom" in line for line in doc.cells[1].output)
    assert doc.cells[2].output == ["#-> receipt from an older run"]
    assert (tmp_path / "values.json").read_text() == contract_before

    # No program cells: refuse.
    empty = tmp_path / "prose.py"
    empty.write_text("# %% [markdown]\n# words only\n")
    assert run_file(empty, echo=quiet) == 1

    # A plain script (no markers) runs whole as the implicit cell
    # zero, produces artifacts, and comes back byte-identical.
    script = tmp_path / "scene.py"
    script_text = '#!/usr/bin/env python\nanswer = 6 * 7\nprint("hi")\n'
    script.write_text(script_text)
    assert run_file(script, echo=quiet) == 0
    assert script.read_text() == script_text, "markerless script must stay untouched"
    values = json.loads((tmp_path / "values.json").read_text())
    assert values["answer"] == 42, values

    # Preamble plus cells: the preamble runs first, cells see its names.
    mixed = tmp_path / "mixed.py"
    mixed.write_text("base = 10\n\n# %%\nresult = base + 1\nresult\n")
    assert run_file(mixed, echo=quiet) == 0
    doc = parse_document(mixed.read_text())
    assert doc.preamble[0] == "base = 10", doc.preamble
    assert doc.cells[0].output == ["#-> 11"], doc.cells[0].output


def test_runner_owns_only_manifested_figures(tmp_path):
    document = tmp_path / "figures.py"
    document.write_text(
        "# %%\n"
        "import matplotlib\n"
        "matplotlib.use('Agg')\n"
        "import matplotlib.pyplot as plt\n"
        "plot = plt.figure()\n"
    )
    quiet = lambda *_: None
    assert run_file(document, echo=quiet) == 0
    generated = tmp_path / "figs" / "plot.svg"
    assert generated.exists()
    assert owned_figure_names((tmp_path / MANIFEST_NAME).read_text()) == {"plot"}

    user_svg = tmp_path / "figs" / "user-owned.svg"
    user_svg.write_text("<svg><!-- mine --></svg>")
    document.write_text("# %%\nanswer = 42\n")
    assert run_file(document, echo=quiet) == 0
    assert not generated.exists(), "a stale Knuth-owned SVG should be removed"
    assert user_svg.exists(), "an unmanifested user SVG must never be deleted"
    assert owned_figure_names((tmp_path / MANIFEST_NAME).read_text()) == set()

    # Migration: a project with no ownership manifest keeps every old SVG.
    legacy = tmp_path / "legacy"
    (legacy / "figs").mkdir(parents=True)
    legacy_svg = legacy / "figs" / "old.svg"
    legacy_svg.write_text("<svg/>")
    legacy_doc = legacy / "analysis.py"
    legacy_doc.write_text("# %%\nvalue = 1\n")
    assert run_file(legacy_doc, echo=quiet) == 0
    assert legacy_svg.exists()


def test_atomic_write_never_exposes_a_partial_destination(tmp_path, monkeypatch):
    destination = tmp_path / "receipt.py"
    destination.write_text("last complete bytes\n")

    def interrupted_replace(source, target):
        assert Path(target).read_text() == "last complete bytes\n"
        raise OSError("simulated interruption before replace")

    monkeypatch.setattr(contract.os, "replace", interrupted_replace)
    with pytest.raises(OSError, match="simulated interruption"):
        runner._atomic_write(destination, "new complete bytes\n")

    assert destination.read_text() == "last complete bytes\n"
    assert list(tmp_path.glob(".receipt.py.*.tmp")) == []


def test_a_comment_only_preamble_is_not_a_cell(tmp_path, monkeypatch):
    """An environment header above the first cell (ENVIRONMENT.md) must not
    count as cell zero: the receipts number the real cells."""
    monkeypatch.setattr(runner.env, "find_uv", lambda: None)
    doc_path = tmp_path / "headed.py"
    doc_path.write_text(
        "# /// script\n# dependencies = []\n# ///\n\n# %%\nx = 1\nx\n"
    )
    lines = []
    assert run_file(doc_path, echo=lines.append) == 0
    assert [line for line in lines if line.startswith("[")] == ["[1/1] ok"], lines
    assert doc_path.read_text().startswith("# /// script\n# dependencies = []\n# ///\n\n# %%\n")
    assert "#-> 1" in doc_path.read_text()


def test_run_moves_into_the_documents_environment(tmp_path, monkeypatch):
    """With a header and uv, the run re-executes on the document's own
    interpreter, carrying the shim and the loop guard."""
    doc_path = tmp_path / "headed.py"
    doc_path.write_text("# /// script\n# dependencies = []\n# ///\n# %%\nx = 1\n")
    fake_python = str(tmp_path / "env-python")
    monkeypatch.setattr(
        runner.env,
        "ensure_environment",
        lambda document: runner.env.Environment(document, fake_python, True),
    )
    calls = []

    def fake_run(command, env=None, **kwargs):
        calls.append((command, env))
        return subprocess.CompletedProcess(command, 3)

    monkeypatch.setattr(runner.subprocess, "run", fake_run)
    lines = []
    assert run_file(doc_path, echo=lines.append) == 3
    (command, environ), = calls
    assert command == [fake_python, "-P", "-m", "knuth", "run", str(doc_path)]
    assert environ[runner.env.IN_ENVIRONMENT_VAR] == "1"
    assert environ["PYTHONPATH"].split(":")[0] == runner.env.shim_dir()
    assert "running in its own environment" in lines[0]
    # Inside the environment the guard stops a second hop.
    monkeypatch.setenv(runner.env.IN_ENVIRONMENT_VAR, "1")
    calls.clear()
    assert run_file(doc_path, echo=lines.append) == 0 and calls == []
    # Already on that interpreter: run here, no hop.
    monkeypatch.delenv(runner.env.IN_ENVIRONMENT_VAR)
    monkeypatch.setattr(
        runner.env,
        "ensure_environment",
        lambda document: runner.env.Environment(document, sys.executable, True),
    )
    assert run_file(doc_path, echo=lines.append) == 0 and calls == []


@pytest.fixture(scope="module")
def environment_on_this_python(tmp_path_factory):
    """A second environment on the Python running these tests: like two uv
    environments on one Python build, its interpreter is a symlink to the
    same binary as ours, and only its folder tells it apart."""
    folder = tmp_path_factory.mktemp("environment")
    venv.EnvBuilder(symlinks=os.name != "nt", with_pip=False).create(folder)
    if os.name == "nt":
        return folder, str(folder / "Scripts" / "python.exe")
    return folder, str(folder / "bin" / "python")


def test_run_moves_into_an_environment_on_its_own_python_build(
    tmp_path, monkeypatch, environment_on_this_python
):
    """The document's environment runs the engine's own Python build. The
    run still moves into it, and the cells see that environment, not ours:
    same binary, different packages."""
    folder, python = environment_on_this_python
    doc_path = tmp_path / "analysis.py"
    doc_path.write_text(
        "# /// script\n# dependencies = []\n# ///\n\n# %%\nimport sys\nprefix = sys.prefix\n"
        "class Shape:\n"
        "    def _repr_svg_(self): return '<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"20\" height=\"10\"><circle r=\"5\"/></svg>'\n"
        "Shape()\n"
    )
    monkeypatch.setattr(
        runner.env,
        "ensure_environment",
        lambda document: runner.env.Environment(document, python, True),
    )
    lines = []
    assert run_file(doc_path, echo=lines.append) == 0, lines
    assert "running in its own environment" in lines[0], lines
    prefix = json.loads((tmp_path / "values.json").read_text())["prefix"]
    assert os.path.samefile(prefix, folder), prefix
    (png,) = (tmp_path / "figs").glob("*.png")
    with Image.open(png) as image:
        assert image.size == (1600, 800) and image.getbbox()


@pytest.mark.parametrize("own_environment", [False, True], ids=["here", "own-environment"])
def test_modules_beside_the_document_import_wherever_the_run_starts(
    tmp_path, monkeypatch, environment_on_this_python, own_environment
):
    """As under `python file.py`, the document's folder comes first on
    sys.path, here and in the document's own environment, for the run
    only; the folder the run was started from is not on it at all."""
    project = tmp_path / "project"
    project.mkdir()
    (project / "knuth_test_beside.py").write_text("ANSWER = 42\n")
    doc_path = project / "analysis.py"
    doc_path.write_text(
        "# %%\n"
        "from knuth_test_beside import ANSWER\n"
        "answer = ANSWER\n"
        "import importlib.util\n"
        "stray = importlib.util.find_spec('knuth_test_stray') is not None\n"
    )
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "knuth_test_stray.py").write_text("")
    if own_environment:
        _, python = environment_on_this_python
        monkeypatch.setattr(
            runner.env,
            "ensure_environment",
            lambda document: runner.env.Environment(document, python, True),
        )
    monkeypatch.chdir(elsewhere)
    # "" on sys.path follows a chdir, which would hide the bug.
    monkeypatch.setattr(sys, "path", [p for p in sys.path if p not in ("", ".")])
    before = list(sys.path)
    lines = []
    try:
        assert run_file(doc_path, echo=lines.append) == 0, lines
    finally:
        sys.modules.pop("knuth_test_beside", None)
    values = json.loads((project / "values.json").read_text())
    assert values["answer"] == 42 and values["stray"] is False, values
    assert sys.path == before, "the document's folder is on sys.path for the run only"


def test_an_unnamed_figure_is_a_file_named_for_its_drawing(tmp_path):
    import hashlib
    import re

    document = tmp_path / "plots.py"
    document.write_text(
        "# %%\n"
        "import matplotlib\n"
        "matplotlib.use('Agg')\n"
        "import matplotlib.pyplot as plt\n"
        "named = plt.figure()\n"
        "\n"
        "# %%\n"
        "plt.plot([1, 2, 3])\n"
        "print('drawn')\n"
        "\n"
        "# %% scratch\n"
        "#| plt.plot([9, 9])\n"
    )
    assert run_file(document, echo=lambda _line: None) == 0
    text = document.read_text()
    refs = re.findall(r"^#-> (figs/fig-[0-9a-f]{8}\.svg)$", text, re.M)
    assert len(refs) == 1, text
    # Under the cell that drew it, after what it printed.
    assert f"print('drawn')\n#-> drawn\n#-> {refs[0]}\n" in text
    svg = (tmp_path / refs[0]).read_text()
    assert refs[0] == "figs/fig-" + hashlib.sha256(svg.encode()).hexdigest()[:8] + ".svg"
    assert owned_figure_names((tmp_path / MANIFEST_NAME).read_text()) == {"named", refs[0][5:-4]}
    unnamed_png = (tmp_path / refs[0]).with_suffix(".png")
    data = unnamed_png.read_bytes()
    assert set((tmp_path / "figs").glob("*.png")) == {unnamed_png, tmp_path / "figs/named.png"}
    with Image.open(unnamed_png) as image:
        assert image.format == "PNG" and max(image.size) == 1600
        assert image.convert("RGB").getextrema()[0][0] < 100

    # The same drawing is the same name and the same bytes.
    assert run_file(document, echo=lambda _line: None) == 0
    assert document.read_text() == text and (tmp_path / refs[0]).read_text() == svg
    assert unnamed_png.read_bytes() == data

    # Another drawing is another name, and the old file goes.
    document.write_text(document.read_text().replace("[1, 2, 3]", "[3, 2, 1]"))
    assert run_file(document, echo=lambda _line: None) == 0
    new = re.findall(r"^#-> (figs/fig-[0-9a-f]{8}\.svg)$", document.read_text(), re.M)
    assert len(new) == 1 and new != refs
    assert (tmp_path / new[0]).exists() and not (tmp_path / refs[0]).exists()
    assert not unnamed_png.exists() and (tmp_path / new[0]).with_suffix(".png").exists()
    assert (tmp_path / "figs" / "named.svg").exists()


def test_the_session_writes_only_the_unnamed_figures_a_cell_still_shows():
    from knuth.session import Session

    session = Session()
    one, two = "fig-00000001", "fig-00000002"
    session.drawn = {one: "<svg>1</svg>", two: "<svg>2</svg>"}
    # No list: everything drawn (knuth run, where every cell's lines are new).
    assert set(session.artifacts()[1]) == {one, two}
    # A list: only what it names is written; the other waits one more
    # write before it is forgotten, in case its cell's lines were not in yet.
    assert set(session.artifacts({one})[1]) == {one}
    assert set(session.artifacts({one, two})[1]) == {one, two}
    assert set(session.artifacts({one})[1]) == {one} and two in session.drawn
    assert set(session.artifacts({one})[1]) == {one} and two not in session.drawn
    assert session.figure(one) == {"name": one, "svg": "<svg>1</svg>"}
