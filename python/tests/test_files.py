"""Documents by path: the engine reads, writes, stats, and renames for the
page (files.py), and the kernel writes the folder contract (contract.py)."""

import json
import os

import pytest

from knuth import contract, files
from knuth.limits import MAX_DOCUMENT_BYTES


def test_open_reads_a_document_and_reports_its_mtime(tmp_path):
    path = tmp_path / "analysis.py"
    path.write_text("# %%\nx = 1\n", encoding="utf-8")
    reply = files.open_document(str(path))
    assert reply["text"] == "# %%\nx = 1\n"
    assert reply["name"] == "analysis.py"
    assert reply["path"] == str(path)
    assert reply["modified"] == int(path.stat().st_mtime * 1000)
    assert "unsaved" not in reply


def test_open_refuses_relative_paths_and_non_files(tmp_path):
    assert "absolute" in files.open_document("analysis.py")["error"]
    assert "does not exist" in files.open_document(str(tmp_path / "nope.py"))["error"]
    assert "not a file" in files.open_document(str(tmp_path))["error"]
    assert files.open_document("")["error"]
    assert files.open_document(None)["error"]
    assert "NUL" in files.open_document("/tmp/a\0b")["error"]


def test_open_refuses_binary_and_oversized_files(tmp_path):
    binary = tmp_path / "blob.py"
    binary.write_bytes(b"\xff\xfe\x00 not text")
    assert "UTF-8" in files.open_document(str(binary))["error"]
    huge = tmp_path / "huge.py"
    with open(huge, "wb") as handle:
        handle.truncate(MAX_DOCUMENT_BYTES + 1)
    assert "larger than" in files.open_document(str(huge))["error"]


from knuth.ipynb import KEPT_IMAGE

NOTEBOOK = json.dumps({
    "cells": [{
        "cell_type": "code", "execution_count": 1, "id": "a1", "metadata": {},
        "outputs": [{"data": {"image/png": "iVBORw0KGgo="}, "metadata": {}, "output_type": "display_data"}],
        "source": ["x = 1"],
    }],
    "metadata": {"kernelspec": {"name": "python3"}},
    "nbformat": 4,
    "nbformat_minor": 5,
}, indent=1) + "\n"


def test_a_notebook_opens_as_itself_and_saves_into_itself(tmp_path):
    notebook = tmp_path / "nb.ipynb"
    notebook.write_text(NOTEBOOK)
    reply = files.open_document(str(notebook))
    assert reply["path"] == str(notebook) and reply["name"] == "nb.ipynb"
    assert reply["text"] == f"# %%\nx = 1\n#-> {KEPT_IMAGE}\n"
    assert reply["modified"] == int(notebook.stat().st_mtime * 1000)
    assert "unsaved" not in reply
    assert not (tmp_path / "nb.py").exists()

    # Saved untouched, the file is the file it was.
    saved = files.save_document(str(notebook), reply["text"])
    assert "error" not in saved and "header" not in saved
    assert notebook.read_text() == NOTEBOOK

    # Saved with a new cell, it is still a notebook, image and all.
    files.save_document(str(notebook), reply["text"] + "\n# %% [markdown]\n# Note\n")
    cells = json.loads(notebook.read_text())["cells"]
    assert cells[0] == json.loads(NOTEBOOK)["cells"][0]
    assert cells[1]["cell_type"] == "markdown" and cells[1]["source"] == ["Note"]
    assert files.open_document(str(notebook))["text"] == f"# %%\nx = 1\n#-> {KEPT_IMAGE}\n\n# %% [markdown]\n# Note\n"


def test_a_new_notebook_is_written_as_one(tmp_path):
    notebook = tmp_path / "fresh.ipynb"
    saved = files.save_document(str(notebook), "# %%\ny = 2\n")
    assert "error" not in saved and "header" not in saved
    data = json.loads(notebook.read_text())
    assert data["nbformat"] == 4 and data["cells"][0]["source"] == ["y = 2"]


def test_renaming_across_the_two_kinds_rewrites_the_file(tmp_path):
    notebook = tmp_path / "nb.ipynb"
    notebook.write_text(NOTEBOOK)
    reply = files.rename_document(str(notebook), "nb.py")
    assert reply["name"] == "nb.py" and not notebook.exists()
    assert (tmp_path / "nb.py").read_text().endswith("# %%\nx = 1\n")

    back = files.rename_document(str(tmp_path / "nb.py"), "again.ipynb")
    assert back["name"] == "again.ipynb" and not (tmp_path / "nb.py").exists()
    cells = json.loads((tmp_path / "again.ipynb").read_text())["cells"]
    # The header the .py gained is the notebook's first cell; the code follows.
    assert cells[0]["source"][0] == "# /// script\n" and cells[-1]["source"] == ["x = 1"]


def test_open_names_a_broken_notebook(tmp_path):
    notebook = tmp_path / "nb.ipynb"
    notebook.write_text("{not json")
    assert "not a notebook" in files.open_document(str(notebook))["error"]


def test_save_writes_atomically_and_creates(tmp_path):
    path = tmp_path / "new.py"
    reply = files.save_document(str(path), "# %%\ny = 2\n")
    # A new file gains its environment header (ENVIRONMENT.md); the text
    # below it is exactly what was handed in.
    written = path.read_text(encoding="utf-8")
    assert written.startswith("# /// script\n") and written.endswith("\n\n# %%\ny = 2\n")
    assert reply["modified"] == int(path.stat().st_mtime * 1000)
    assert list(tmp_path.glob(".new.py.*.tmp")) == []


def test_save_keeps_crlf_bytes_as_given(tmp_path):
    """The page owns line endings; the engine writes what it is handed."""
    path = tmp_path / "crlf.py"
    files.save_document(str(path), "# %%\r\nx = 1\r\n")
    written = path.read_bytes()
    assert written.startswith(b"# /// script\r\n") and written.endswith(b"# ///\r\n\r\n# %%\r\nx = 1\r\n")
    assert b"\n" not in written.replace(b"\r\n", b"")


def test_save_refuses_bad_input(tmp_path):
    assert "absolute" in files.save_document("x.py", "")["error"]
    assert "string" in files.save_document(str(tmp_path / "x.py"), 3)["error"]
    assert "not a file" in files.save_document(str(tmp_path), "")["error"]


def test_stat_reports_mtime_or_none(tmp_path):
    path = tmp_path / "a.py"
    assert files.stat_document(str(path)) == {"path": str(path), "modified": None}
    path.write_text("x")
    assert files.stat_document(str(path))["modified"] == int(path.stat().st_mtime * 1000)
    assert "absolute" in files.stat_document("a.py")["error"]


def test_rename_stays_in_the_folder(tmp_path):
    path = tmp_path / "old.py"
    path.write_text("x")
    reply = files.rename_document(str(path), "new.py")
    assert reply["path"] == str(tmp_path / "new.py") and reply["name"] == "new.py"
    assert (tmp_path / "new.py").read_text() == "x" and not path.exists()
    (tmp_path / "taken.py").write_text("y")
    assert "already exists" in files.rename_document(str(tmp_path / "new.py"), "taken.py")["error"]
    assert "file name" in files.rename_document(str(tmp_path / "new.py"), "../x.py")["error"]
    assert "file name" in files.rename_document(str(tmp_path / "new.py"), "sub/x.py")["error"]
    assert "does not exist" in files.rename_document(str(tmp_path / "gone.py"), "z.py")["error"]
    assert files.rename_document(str(tmp_path / "new.py"), "  ")["error"]


def test_write_contract_is_shared_and_owns_only_what_it_wrote(tmp_path):
    (tmp_path / "figs").mkdir()
    (tmp_path / "figs" / "theirs.svg").write_text("<svg/>")
    contract.write_contract(tmp_path, {"a": 1}, {"mine": "<svg>1</svg>"})
    assert json.loads((tmp_path / "values.json").read_text()) == {"a": 1}
    assert (tmp_path / "figs" / "mine.svg").read_text() == "<svg>1</svg>"

    contract.write_contract(tmp_path, {}, {"other": "<svg>2</svg>"})
    assert not (tmp_path / "figs" / "mine.svg").exists()  # ours, now stale
    assert (tmp_path / "figs" / "theirs.svg").exists()  # never ours
    assert (tmp_path / "figs" / "other.svg").exists()
    assert list(tmp_path.glob(".*.tmp")) == []


def test_write_contract_extra_files_land_in_the_same_generation(tmp_path):
    document = tmp_path / "paper.py"
    contract.write_contract(tmp_path, {}, {}, extra=[(document, "# %%\n")])
    assert document.read_text() == "# %%\n"


def test_legacy_svg_does_not_claim_a_user_png(tmp_path):
    figs = tmp_path / "figs"
    figs.mkdir()
    (figs / "mine.png").write_bytes(b"mine")
    manifest = tmp_path / ".knuth-artifacts.json"
    manifest.write_text('{"version": 1, "figures": ["figs/mine.svg"]}')
    contract.write_contract(tmp_path, {}, {"mine": "<svg/>", "other": "<svg/>"})
    assert json.loads(manifest.read_text())["pngs"] == ["figs/other.png"]
    assert (figs / "other.png").is_file()
    contract.write_contract(tmp_path, {}, {})
    assert (figs / "mine.png").read_bytes() == b"mine"
    assert not (figs / "other.png").exists()


def test_png_uses_only_embedded_images_and_updates_with_the_svg(tmp_path):
    from PIL import Image

    image = tmp_path / "external.png"
    Image.new("RGB", (10, 10), "red").save(image)
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10">'
        f'<image width="10" height="10" href="{image.as_posix()}"/>'
        '<rect x="10" width="10" height="10" fill="blue"/></svg>'
    )
    png = tmp_path / "figs" / "plot.png"
    for color, expected in [("blue", (0, 0, 255, 255)), ("white", (255, 255, 255, 255))]:
        contract.write_contract(tmp_path, {}, {"plot": svg.replace("blue", color)})
        with Image.open(png) as rendered:
            assert rendered.getpixel((400, 400))[-1] == 0
            assert rendered.getpixel((1200, 400)) == expected
        if color == "white":
            png.unlink()
            contract.write_contract(tmp_path, {}, {"plot": svg.replace("blue", color)})
            assert png.exists()


def test_write_contract_refuses_unsafe_figure_names(tmp_path):
    with pytest.raises(ValueError):
        contract.write_contract(tmp_path, {}, {"../escape": "<svg/>"})
    assert not (tmp_path / "values.json").exists()
    assert list(tmp_path.glob(".*.tmp")) == []


def test_save_to_a_new_path_adds_the_environment_header(tmp_path):
    """ENVIRONMENT.md: a new document gets a header; the reply carries the
    lines so the page can splice them into its copy."""
    from knuth import env

    path = tmp_path / "fresh.py"
    reply = files.save_document(str(path), "# %%\nx = 1\n")
    assert reply["header"] == env.header_lines(path.read_text())
    assert path.read_text().endswith("\n\n# %%\nx = 1\n")
    assert env.parse_header(path.read_text())["dependencies"] == []
    # An existing file is never given one, and a text that already has one
    # is left as written.
    again = files.save_document(str(path), "# %%\nx = 2\n")
    assert "header" not in again and env.find_header(path.read_text()) is None
    headed = tmp_path / "headed.py"
    text = "# /// script\n# dependencies = []\n# ///\n# %%\n"
    assert "header" not in files.save_document(str(headed), text)
    assert headed.read_text() == text
