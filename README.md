# Knuth

Knuth is a notebook for Python that saves plain `.py` files. You write in
cells, run them against a live Python session, and see the results under
each cell. The file stays a Python script anyone can run.

Try it in your browser: **<https://knuth.tayweid.io>**

<p align="center">
  <img src="docs/images/document.png" width="720"
       alt="A Knuth document: a heading and a sentence of text, a code cell with its result 0.062 underneath, and a cell that draws a line chart of GDP, shown below it">
</p>

## Why

Jupyter notebooks are JSON: they diff badly and can't be run with
`python`. Plain scripts lose the cells, the outputs and the live session.

Knuth keeps the script. Cells are marked with `# %%`, which VS Code,
Spyder and PyCharm already understand, and outputs are saved as comments,
so git shows a changed result beside the code that changed it.

Knuth is the computing half of a pair; [Plass](https://github.com/tayweid/plass)
is the writing half. Knuth puts the numbers and figures you name into the
project folder, and the paper reads them from there.

## Install the web app

On the [Knuth website](https://knuth.tayweid.io), click **Install** when
offered, or open the chevron beside **Open** and choose **Install Knuth**
when available. Knuth gets its own icon and window. Python still runs in
the browser and needs a network connection. Launching the app opens Knuth,
where you can use **Open** to resume a saved file.

## Install the Mac app

Paste this into Terminal:

```sh
curl -fsSL https://knuth.tayweid.io/install | bash
```

This puts Knuth in Applications. Run the same line again to update. Needs
macOS 13 or later.

The first time you open it, Knuth asks whether to install Python. **Yes**
gets a Python of Knuth's own through [uv](https://docs.astral.sh/uv/)
(about 60 MB, once), leaving anything already on your Mac alone. **Not
now** runs Python inside the window with [Pyodide](https://pyodide.org):
the common packages work, but it needs the network and documents aren't
reproducible. Change it later under **Knuth → Choose Python…**.

To have `.py` and other code files open in Knuth when you double-click
them, choose **Knuth → Make Knuth the Default Editor…**.

### Windows, Linux, or the terminal

Knuth also runs as a local web page, served by a Python package:

```sh
python3 -m pip install --upgrade --force-reinstall "knuth @ https://github.com/tayweid/knuth/archive/refs/heads/main.zip#subdirectory=python"
knuth app ~/my-project
```

On Windows, use `py` in place of `python3`. `knuth app` opens Knuth in
your browser, working in that folder. Keep the terminal open; Ctrl-C
stops it. If it won't connect, run `knuth doctor`.

## Your files

A Knuth document looks like this on disk:

```python
# %% [markdown]
# # Growth
# The yearly rate we report in the paper.

# %%
gdp = [100, 103, 106.2]
rate = round(gdp[-1] / gdp[0] - 1, 3)
rate
#-> 0.062

# %% scratch
#| sum(gdp) / len(gdp)
```

There are three kinds of cell:

- **Code cells** (`# %%`) are your program.
- **Text cells** (`# %% [markdown]`) are notes in Markdown, with math in
  `$…$`. You edit them as formatted text, not as comments.
- **Scratch cells** (`# %% scratch`) are for poking at things. They're
  saved commented out (`#|`), so `python analysis.py` skips them.

Lines starting `#->` are saved output, written by Knuth. ⌘⇧E switches
to the file itself, outputs and all:

![The same document as the plain .py file: the cell markers, the code, and the saved outputs on lines starting #->](docs/images/plain-file.png)

Code runs in the project folder, so `pd.read_csv("data.csv")` finds the
file beside it. Knuth saves as you type; **Autosave**, under Open's
chevron, turns that off for one document, and a Save button shows beside
its name.

Have notebooks? A `.ipynb` opens like any other document and saves back
into itself: cells you did not run keep their outputs, cells you ran get
their printed output and figures, and Jupyter still opens it. Lines Jupyter runs but Python does not (`%matplotlib inline`,
`!pip install …`) show as `#% ` comments and go back as they were. To leave
notebooks behind instead, `knuth import *.ipynb` turns a whole folder into
`.py` documents, or rename one from `.ipynb` to `.py`.

## Course links

To share an exercise, append the URL of a public `.ipynb` or `.py` file to
`https://knuth.tayweid.io/?url=`. For example,

```text
https://knuth.tayweid.io/?url=https://econ-0150.tayweid.io/parts/part-1-1/Exercise_1_1.ipynb
```

The web app accepts links from `econ-0150.tayweid.io` and
`econ-0100.tayweid.io`. Each visit starts with the posted exercise.
Python runs in your tab. You decide when to run each cell.

In desktop Chrome or Edge, choose **Save…** when the exercise opens.
Pick a folder for this exercise. Knuth saves a copy there immediately
and autosaves your edits. If the name is taken, Knuth numbers the new
copy. You can also **Continue without saving** and use **Save…** later.
Browsers without folder access offer a download. Download again after
further edits.

Use a dedicated exercise folder. Python can read and update CSV and TSV
files in that folder and its subfolders. Drop `data.csv` next to your
saved notebook, then try this in a cell.

```python
from pathlib import Path
import pandas as pd

df = pd.read_csv("data.csv")
df.to_csv("results.csv", index=False)
Path("reports").mkdir(exist_ok=True)
df.describe().to_csv("reports/summary.csv")
```

Knuth refreshes inputs before each cell. After changing a file, rerun
the cell that reads it. Use `pd.read_csv("inputs/data.csv")` for a file
in an `inputs` subfolder. On a successful run, Knuth saves regular files
you write with relative paths and puts plots in `figs/` as SVG and PNG.
Deleting a file in Python leaves the copy on disk alone. Hidden folders
and files are skipped. Without folder access, outputs stay in the tab.

To continue another day, open the saved notebook. If you installed
the public Knuth app from desktop Chrome, use **Open With → Knuth** on
the `.ipynb` file. Set Knuth as the default for `.ipynb` to double-click
it next time. You can also use **Open** or **Recent** in Knuth.

Use the same browser profile. Knuth reconnects the folder you chose
when you saved. If asked, click **Allow** to restore access or **Attach
folder** to select it again. Rerun cells to recreate Python variables.
The course link always gives you a fresh copy. Knuth doesn't upload your work
or require a Drive account. Course CSVs under `/data/` on either site
work with `pd.read_csv` using their full HTTPS URL.

## Values and figures

When a code cell runs, Knuth writes what it named into the document's
folder:

- Numbers, strings, lists and dicts go into `values.json`. Course copies
  in the browser skip this file.
- Knuth saves each figure as SVG and PNG in `figs/`. For example,
  `growth, ax = plt.subplots()` makes `growth.svg` and `growth.png`.
- A bare `plt.plot(...)` gets a name based on the drawing, such as
  `fig-3a9c1e07.svg` and `fig-3a9c1e07.png`.
- Leave a manims object or another object with `_repr_svg_()` as the
  last expression in a cell. Knuth shows the drawing and saves both
  formats under a name based on the drawing. If the method returns
  `None`, Knuth shows the usual text representation.

The notebook uses the SVG. The PNG is 1,600 pixels on its longer side
and ready to use elsewhere. Rerun existing cells to get PNGs. Knuth
leaves a matching PNG alone if it has no record of creating it.

Underscore names and scratch cells are left out. A paper in Typst or Plass
reads these files directly, so the whole build is one line, with neither
app open:

```sh
knuth run analysis.py && typst compile paper.typ
```

`knuth run` is the check that your document really works. It starts a
fresh Python, runs the code cells top to bottom, stops at the first error,
and rewrites the outputs and `values.json`. Scratch cells don't run.

The pill at the top right has three small icons, for variables, data
and figures, which light up once the session holds one. Click one to
open a column of three cards beside your cells, that one open and the
other two shrunk below it: every name the session holds, DataFrames in
a table you can scroll, figures full size. Click a shrunk card to open
it.

![The Session column beside the document: the Variables card open with every name the session holds, growth and ax marked + by the last run; Data and Figures shrunk below it](docs/images/session.png)

To share the work as a document, click **Export** in the bar. It writes
a Markdown file beside your `.py`, with your text, tables and figures
and none of the code, ready to open in
[Plass](https://plass.tayweid.io) to make the PDF.

## Packages

A document can list its own packages in a standard header at the top
([PEP 723](https://peps.python.org/pep-0723/)):

```python
# /// script
# requires-python = ">=3.13"
# dependencies = [
#     "pandas==2.3.2",
# ]
#
# [tool.uv]
# exclude-newer = "2026-09-26T00:00:00Z"
# ///
```

You rarely type this. With uv's Python, when a cell imports something the
document doesn't list, Knuth adds it at an exact version and runs the cell
again, asking first if it needs a download. The date line holds
everything underneath, so the file installs the same way years from now.

The header is only comments, so the file still runs elsewhere:
`uv run analysis.py` builds the environment and runs it, and
`knuth env analysis.py` prints the Python to point VS Code or Spyder at.
More in [ENVIRONMENT.md](./docs/ENVIRONMENT.md).

In the browser and with built-in Python, Knuth reads the same header and
tries to install missing imports automatically. To name a package explicitly,
put a line like `# %pip install seaborn==0.13.2` in a cell. Packages outside
Pyodide's catalog need a pure Python wheel or a compatible WebAssembly
wheel on PyPI, including for their dependencies.

## Other files

Knuth opens more than notebooks:

- **CSV and TSV** open as a table you can edit.
- **Excel** workbooks (`.xlsx`) open read-only, one sheet at a time. Save
  a sheet as CSV to edit it. This needs Python on your computer, not
  Pyodide.
- **Code and text** in about a hundred other languages (Markdown, R,
  Julia, LaTeX, JSON, shell, …) open in a plain editor with highlighting.

## Track Changes

In Knuth.app, open **Track Changes** (⇧⌘H) to see earlier versions. A
notebook’s history includes `values.json`, its generated SVG figures
and the PNG companions Knuth owns. Choose the file alone to
restore just the notebook, or choose the whole folder to include other
work beside it. Knuth remembers the choice for that notebook.

Select a version to see what changed, then **Open in editor** to read a
recorded file in its own window. Notebook cells show their saved outputs.
**Source** shows the original text, including the JSON for Jupyter files.

A save records the bytes written by the selected Python backend. Cell
runs also record the outputs written to disk. Track Changes can show
versions from ordinary Git commits and from the older
`claerbout-autosave` record. [How Knuth keeps versions](./docs/AUTOSAVE.md)

## Keys

| Keys | Does |
| --- | --- |
| ⇧⏎ | Run the cell and go to the next one |
| ⌘⏎ | Run the cell and stay |
| ⌥⏎ | Run the cell and add a new one below |
| ⌘⇧⏎ | Add a cell below without running |
| Esc | Leave the cell for command mode (Enter goes back in) |
| A / B | Add a code cell above / below (command mode) |
| S / M / Y | Make the cell scratch / text / code (command mode) |
| O | Clear the cell's output (command mode) |
| D D | Delete the cell (command mode; ⌘Z brings it back) |
| ↑ / ↓ | Move to the cell above / below (command mode) |
| Ctrl-Space | Complete a name from the live session |
| ⌘F | Find and replace, across every cell (⌘G / ⇧⌘G step, Esc closes) |
| ⌘⇧E | Switch between cells and the plain file |
| ⌘S / ⌘O | Save / open |
| ⇧⌘H | Track Changes (Mac app) |

The buttons down the left side add cells, run everything, re-run only
what your edits made out of date, and stop.

## The command line

| Command | Does |
| --- | --- |
| `knuth app [folder or file]` | Start Knuth and open it in the browser |
| `knuth run file.py` | Run the document fresh and rewrite its outputs |
| `knuth env file.py` | Build the document's packages, print its Python |
| `knuth import a.ipynb …` | Turn notebooks into `.py` documents |
| `knuth doctor` | Report versions and whether Knuth is running |
| `knuth serve` | Run Knuth in the foreground, without opening a browser |
| `knuth agent install` | On a Mac, keep Knuth running in the background |

## Status

Knuth is a preview, built and kept up by one person. Keep your documents
in git or another backup. Report bugs as GitHub issues and security
problems privately ([SECURITY.md](./docs/SECURITY.md)).

Knuth runs your Python with your permissions. It is not a sandbox, so
only open documents you'd run yourself.

## Working on Knuth

```sh
npm install
npm run dev                  # http://localhost:5198
npm test
npm run test:browser         # after: npx playwright install chromium
KNUTH_TEST_PYODIDE=1 npm run test:browser -- pyodide.spec.ts  # downloads Python and packages

python3 -m venv .venv && .venv/bin/pip install -e 'python[test]'
.venv/bin/knuth serve        # the engine; the dev page reaches it through vite
.venv/bin/python -m pytest python/tests
```

`npm run app` runs the Mac app from the checkout, beside an installed one.
`npm run install:local` installs the checkout's build as Knuth.app.
`npm run screenshots` (with the dev server running) retakes the pictures
in this README.

Design notes are in [docs/](./docs): [DESIGN.md](./docs/DESIGN.md) (the
file format), [SAME_ORIGIN.md](./docs/SAME_ORIGIN.md) (how the page
reaches Python safely), [APP.md](./docs/APP.md) (the Mac app) and
[ROADMAP.md](./docs/ROADMAP.md) (what's next).

## The name

Knuth is named for Donald Knuth, whose literate programming mixed prose
and code in one file. It's part of the Claerbout family, named for Jon
Claerbout, who argued that a paper should ship with the code that
reproduces it.

## License

[MIT](./LICENSE) © 2026 Taylor J Weidman
