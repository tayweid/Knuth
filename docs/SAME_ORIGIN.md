# Knuth — the engine serves the app

Design notes from a working session (2026-08-17), after a day spent debugging
pairing rather than using the workbench. Supersedes DEPLOYMENT.md where they
conflict: the hosted PWA stays as a demo, but the app you actually use is
served by the engine that runs your code.

## Why: the origin split is where the bugs live

The version that worked (`d9878ae`) had **zero** occurrences of `capability`,
`pairing`, or `origin` in `server.py`. The handshake was `attach{session}`.
Nothing could refuse you. Ten commits later that file has 47, and the engine
can turn a browser away six different ways — bad origin, protocol mismatch,
missing capability, expired pairing token, session cap, kernel start failure
— which surface as four messages, two of them indistinguishable from "it is
broken."

None of that complexity is about executing Python. All of it exists because
the page comes from `knuth.tayweid.io` and the engine listens on
`127.0.0.1`. A remote page cannot read a local file, so a secret has to hop
CLI → browser storage, and every hop is a failure. The three bugs found on
2026-08-17 were all hops:

- the launcher opened the PWA's app shim, which silently drops the URL
  fragment carrying the token (`abe5fcd`);
- it could not tell delivery had failed, because `open` exits 0 either way;
- one rejected socket deleted the shared capability, unpairing every window
  and every future double-click, recoverable only from a terminal.

Jupyter has the same token problem and a far easier version of it, because
Jupyter serves its own UI. That is the whole idea here.

DECIDED: the fix is not more hardening of the hop. It is deleting the hop.

## The shape

`knuth serve` binds `127.0.0.1:5197` and answers both protocols on that one
port:

- `GET /` → `index.html` from the installed package
- `GET /assets/*`, `/manifest.webmanifest`, `/sw.js`, `/icons/*` → package data
- WebSocket upgrade on the same port → today's kernel protocol, unchanged

The `websockets` library already supports this: `serve(process_request=...)`
returns an HTTP `Response` for non-upgrade requests and `None` to let the
handshake proceed (verified against websockets 17.0.1, the pinned version).
No aiohttp, no starlette, no second port. `websockets` remains the single
runtime dependency.

DECIDED: one port, one origin, one dependency. A second port would recreate
the split we are removing.

## Security: what actually protects the engine

The engine executes arbitrary Python, so the question is who may open the
socket. Three things answer it, and only one of them needs to exist:

1. **Bind to loopback.** Nothing off this machine can reach the port.
2. **Exact Origin check on the upgrade.** Browsers set `Origin` themselves
   and a page cannot forge it, so `evil.example` cannot open the kernel
   socket even though it can reach the port. This is the real defense
   against the realistic threat, and it survives unchanged.
3. **A shared secret.** Today this is the durable capability, and it is the
   entire source of our pain.

Once the page and the engine share an origin, the third item earns much less
than it costs. A malicious page can issue a no-cors `GET` at the engine but
cannot read the response, so it cannot lift a token the server hands out. A
non-browser local process *can* read it — but a process running as you can
run `python` directly, so the token protects nothing it could not already
have.

DECIDED: the durable, on-disk capability goes away. It exists only to be
carried across origins.

DECIDED 2026-10-01 (Taylor deferred to the recommendation): no per-process
token, for now. The origin check is the boundary, and since the dev proxy
(below) the dev loop shares it; a token minted by the engine and injected
into `index.html` would reintroduce a dev-only path, because in
development vite serves the page and the engine could not inject it.
Reopen if the origin check ever gains a second implementation or if a
served page becomes readable by another local origin. The earlier
reasoning stays for that day: it buys defense in depth against a
future bug in the origin check, and it costs almost nothing now that the
server serving the page is the server holding the secret — no file, no
`localStorage`, no URL fragment, no delivery to confirm. The important
property either way: **a rejected client can always re-fetch what it needs
over the same origin**, so "unpaired forever" stops being a reachable state.

INVARIANT to hold: the HTTP surface is read-only static assets. Every
state-changing or code-executing path goes through the origin-checked
WebSocket. A cross-origin page can blindly issue GETs; it must never be able
to cause an effect with one.

## What this deletes

Files that exist mostly to move a secret between origins:

| File | Lines |
|---|---|
| `python/knuth/hosted.py` (delivery machinery) | 302 |
| `python/knuth/config.py` (capability file) | 128 |
| `python/tests/test_hosted.py` | 246 |
| `python/tests/test_config.py` | 58 |

Plus the pairing lines threaded through files that stay: `server.py` (50),
`src/kernel/kernel.ts` (56), `agent.py` (9), `onboarding.ts` (4).

A launcher still exists — something must start the engine and open a window
— but it becomes "start the server, open `http://127.0.0.1:5197`." No
bundle-id lookup, no delivery routes, no `pairing_status`, no confirmation
loop, no `PairingBroker`, no `#pair=` fragment, no storage listener, no
pairing retry, and no `unauthorized` / `pairing_expired` states in the UI.

Two of the six refusal paths survive: the session cap and kernel start
failure. Both should say what they are instead of both saying "Python engine
unavailable" — that is worth fixing regardless of this design. (Done,
2026-08-18: `18b6040` gave each refusal its own message.)

## Packaging and version skew

The built frontend ships inside the wheel as package data (`knuth/web/`).
`npm run build` output is copied there by the release workflow, which already
exists for release assets (`c15562c`). Users install a wheel; nobody needs
Node to run Knuth.

The happy consequence: **app and engine ship as one artifact and cannot
disagree.** `PROTOCOL_VERSION` stays as a cheap assertion but should never
fire again, and the "Update the local engine" wall becomes unreachable in
normal use. Today the hosted app and a stale local engine skew routinely.

DECIDED (2026-08-18, `d6659d0`): built assets are committed to
`python/knuth/web/`, because the documented install — pip from a bare GitHub
archive — has to work today, and `npm run check:web` fails the build when the
committed app is older than its sources. It can move to a CI-built release
wheel later without users noticing; revisit at the first tagged release
(ROADMAP.md).

## The dev loop

Neither pip nor Pages belongs in the inner loop:

- `pip install -e python` — the engine runs from source; a restart picks up
  edits.
- `npm run dev` — vite at `127.0.0.1:5198` with HMR, unchanged.

DONE 2026-10-01 (Taylor: "one code path is good"): vite proxies the page's
WebSocket to the engine (`vite.config.ts`: the root path, upgrades only,
every plain request stays vite's, and the proxied upgrade carries the
engine's own origin as its `Origin`), so the dev page talks to
`127.0.0.1:5198` for everything and the engine sees the origin it serves
itself on. Dev and production exercise the same code path, and `knuth
serve` needs no `--origin` for development; the flag stays for a
deployment that really serves the page from elsewhere. `KNUTH_ENGINE`
names another engine address for vite (default `http://127.0.0.1:5197`).
Checked with a live engine started plainly and the dev page attaching
through the proxy, vite's own HMR socket untouched.

Measured for reference, so the shipping choice is made on numbers: a pip
install from a GitHub archive is **1.8s cold, 1.4s warm** (845 KB, pure
Python, one dependency). A Pages deploy is minutes. pip is faster per update;
Pages is hands-off and reaches every machine at once. Neither matters during
development.

## The PWA still works — measured, not assumed

A spike on 2026-08-17 installed a PWA from `http://127.0.0.1:5199` and
double-clicked a file registered through `file_handlers`:

| Question | Result |
|---|---|
| Installable from a localhost origin | yes — `standalone=true` |
| `file_handlers` registers with macOS | yes — double-click launched the app |
| File delivered via `launchQueue` | yes — name and size received |
| Contents readable | yes |
| **All of the above with the server stopped** | **yes** |

The last row matters most. The service worker serves the shell and the file
handle comes from the OS, not the server, so a double-click opens the app and
shows the file even when the engine is not running. The window can then say
"start the engine" — the behavior we have today, without the origin split.

Consequences to design around:

- **The port is the app's identity.** `http://127.0.0.1:5197` *is* the
  installed app. A port collision does not degrade it; it makes it a
  different app that needs reinstalling. The engine should own 5197 firmly
  and fail loudly rather than silently drifting to another port.
- **`.py` is contested.** Leave it to the local version and the user's
  existing editor.

Updated 2026-12-23. Both browser versions can install. The public site
runs Python in the browser and uses `hosted.webmanifest`, which opens
Knuth at its home page and registers only `.ipynb`. Each selected notebook
opens in a separate window. The local engine's manifest retains its
broader file types. The desktop shell loads neither manifest.

The launch queue supplies a file handle. Wait for session restoration
before loading that file so an old snapshot cannot win the race. Use
the same file identity checks as Open to reconnect a remembered folder.
When Chrome requires another grant, keep the Allow button visible through
the kernel restart. A new file in an unknown directory requires a separate
folder selection.

When the browser offers installation, the Recent menu shows Install Knuth.
A one-time chip offers the same action. It waits for the student to
finish the opening save dialog and leaves any active message in place.

## Who receives the double-click with the local engine

A web page cannot start a program; that is the one thing browsers exist to
prevent. So the installed PWA can open on a double-click but can never start
the engine. Something has to have started it first.

Two ways to close that, and we considered both:

- **A native `.app` launcher** that owns the `.py` association, starts the
  engine, then opens the window. Works from cold with nothing running —
  verified: `osacompile` builds one with no dependencies and no Xcode, and it
  receives the file path. But it is a *second* registration: two "Knuth"
  entries in Spotlight and the Applications folder, next to the PWA.
- **The launchd agent**, which keeps the engine running from login, so the
  double-click always finds one.

DECIDED: the agent, not a launcher app. One icon in the Dock — the PWA's own,
separate from Chrome, with its own ⌘-Tab entry — is worth more than avoiding
an idle Python process, and `agent.py` already exists. It is also the
ordinary pattern for this shape of tool (Docker, Ollama, Syncthing).

When the engine is *not* running, the double-click still opens the app: the
service worker serves the shell and the file arrives from the OS, not the
server (both measured in the spike). The window shows the document and the
one command to start the engine, and the client's 2s reconnect means it heals
itself the moment that command runs — no reload, no second double-click.

## First run

Two commands and one optional click, the same shape as
`pip install jupyter` + `jupyter notebook`:

1. `pip install knuth`
2. `knuth app` — starts the engine, opens the app, and asks **once** whether
   to keep it running at login (that is `knuth agent install`, folded in
   rather than a separate command the user has to know about)
3. Optional: click **Install** in the app window for the icon and the
   tab-less window. Skipped, everything still works in a tab.

DECIDED: no separate `knuth agent install` step in the documented flow. A
setup step a user can skip and then not understand why double-click fails is
worse than one prompt at the only moment it makes sense.

None of it recurs. After first run the loop is: double-click a `.py`.

## Migration

Each step is shippable on its own; the app keeps working throughout.
Steps 1–3 and 5 are done; step 4 remains.

1. **DONE — Serve assets from the engine.** `process_request` + package data. The
   app still pairs exactly as it does today. Verifies the serving path in
   isolation.
2. **DONE — Same-origin handshake.** Origin check only; no token was added
   (see Security — it earns little once the page and engine share an origin,
   and it is easy to add later). Deleted `PairingBroker`, `pairing_status`,
   `create_pairing`, `config.py`, the delivery machinery, `knuth agent pair`,
   `rotate-token`, and every pairing state in `kernel.ts` / `onboarding.ts`.
   Net: 306 insertions, 1466 deletions. The kernel URL and the page's CSP
   now derive from the serving origin, so the engine works on any port.
3. **DONE — Package the frontend** into the wheel: `python/knuth/web/` is
   committed and freshness-gated (`npm run check:web`), and the install
   command points at the GitHub archive. The leftover — the Pages demo
   was still technically installable, its manifest unconditional — closed
   2026-10-01: `index.html` carries no manifest link; `main.ts` adds one
   for loopback tabs. Hosted tabs gained a separate manifest on 2026-12-23
   (see above).
4. **Install locally as a PWA**, confirm `.py` handlers and the offline
   shell against the real app rather than the spike.
5. **DONE (2026-08-18, `18b6040`)** — the two remaining refusals stopped
   sharing a screen.

## Risks

- **Stale service worker after an upgrade.** `pip install --upgrade` changes
  the assets under a cache the browser controls. The worker is already
  network-first, which mostly handles it; the cache name should include the
  package version so an upgrade cannot be served an old shell offline.
- **The engine must own its port.** Covered above; needs a real error path,
  not a fallback port.
- **Losing the zero-install story.** Anyone wanting to try Knuth now installs
  Python first. The hosted demo softens this but does not replace it. This is
  the genuine cost of the design and it should be taken deliberately.
- **One more thing to get right at release time**: the wheel now carries a
  frontend build. A release that forgets to rebuild ships a stale UI with a
  current engine — the skew we just eliminated, reintroduced through the
  build. The release workflow must build assets, not copy whatever is in the
  working tree.

## Open questions

- Keep a per-process token, or origin check alone? (See Security.)
- ~~Built assets committed, or CI-only release artifacts?~~ DECIDED:
  committed (see Packaging).
- Does the launchd agent survive? It solves "engine not running when you
  double-click a file," which the offline shell now handles gracefully but
  does not fix. Serving assets from the agent makes it more useful, not less.
- ~~What happens to `knuth agent pair` and `rotate-token`?~~ Deleted in
  step 2; `knuth agent` keeps `install`/`uninstall`/`status`/`restart`.


## Pyodide in the preview (branch `pyodide`, 2026-08-18; rebased 2026-09-26)

The hosted build stopped being able to reach a local engine when the pairing
layer went, which left it a workbench that cannot run anything. Pyodide closes
that: the preview runs Python in the tab, so `knuth.tayweid.io` becomes usable
without installing anything, and the local app stays exactly as it is.

DECIDED: not a second implementation of the session. The browser loads the
same `knuth.session` and `knuth.kernel` modules the sidecar runs and calls the
same `handle_request` dispatcher, so a run, a namespace snapshot, a table
window, and every limit are the same code in both backends. `kernel.py`'s
subprocess loop was refactored to expose that function; nothing about its
behaviour changed. The notebook converter rides along the same way (`ipynb.py`
and `percent.py` load into the tab), so an `.ipynb` opens, and saves back into itself, in the
preview too. Anything that diverges between the two backends would be a way
for them to disagree, so almost nothing does.

The backend is chosen by where the page came from — loopback means an engine
served it, anything else means there is none — and the Pyodide path is a
dynamic import, so the local bundle does not carry a runtime it will never
load. `?python=browser` forces the in-tab backend on a local page, for
testing the preview without deploying it. The rebase onto the app work
(APP.md) needed nothing from the kernel side: the in-tab kernel answers the
documents-by-path requests as a missing engine would, so the file manager
stays in handle mode there, which is what a static host can offer.

Pyodide 0.29.5 loads packages from its catalog when a cell imports them,
including numpy, pandas, scipy, matplotlib, statsmodels and scikit-learn.
Its micropip 0.11.1 can also install pure Python wheels and compatible
WebAssembly wheels from PyPI. In particular, it recognizes the
`pyemscripten_2025_0_wasm32` platform tag, so a package can ship a
compiled extension for the browser under its usual name.

The page sends the preamble with each run because the tab has no disk to
read it from. The tab uses `knuth.env.parse_header` to install the
document's PEP 723 requirements first (ENVIRONMENT.md), then tries PyPI
for any top-level imports it still cannot satisfy.
Installs are reported the way the engine reports its own — `dependency`
events the page toasts — and never on the cell's stream, so a receipt
never carries an "Installing" line that a run under real Python would not
produce. They are not written back into the header: the tab reads a
header and never writes one (APP.md), so reproduction stays the engine's
job, where uv owns the header. A `# %pip install name` or `# !pip install name` line names a
package outright, for the cases where import name and package name differ
(`import slugify` ← `python-slugify`); a notebook's own `!pip install seaborn`
reads `#% !pip install seaborn` in the document and counts the same, so it
keeps working here and stays inert under a real Python. If no compatible
wheel is available, Knuth reports micropip's reason for the failure.

Figures can come from matplotlib or from the last expression's
`_repr_svg_()` method. The latter works without importing matplotlib.
Interrupting running Python still needs a shared memory buffer and
cross-origin isolation, which the static host does not provide.

The page's meta CSP has to admit the CDN that serves Pyodide, and PyPI's
two hosts for micropip. Nothing local needs any of that, so the engine
sends its own stricter policy as a header when it serves the page;
browsers enforce every policy they are given, so the local app still
cannot reach the network.

OPEN: the CDN. Vendoring Pyodide into the Pages deploy would remove the
third-party dependency, but the staging step copies the deploy into the wheel,
so it would also put ~25 MB of WebAssembly into every pip install. That needs
the two builds separated before it is worth doing.

## Course links in browser Python

The hosted page accepts `?url=` with a public HTTPS course notebook. It
fetches one file without credentials or redirects, converts it with the
usual notebook reader and runs no cells on open. Keep the course origins
in the page's connect-src list and the link reader in sync. The shell
and native Python path do not accept these links.

A link starts a separate copy. It cannot inherit a previous file or folder
grant, even for the same filename. Drop the link parameter after opening so
that reloading the tab restores the student's work. The ordinary tab
snapshot is temporary. The durable copy is the file the student chooses.

When a course link opens, offer Save and Continue without saving before
the first edit. Save opens the browser's directory picker during the click.
Write a new copy immediately, numbering it if the filename is taken.
Only a successful write attaches the file for autosave. Cancel returns
to the dialog. Students who continue can pick a folder later with Save.
Browsers without a directory picker offer a download and require another
download after edits.

Before each cell runs, browser Python mirrors CSV and TSV files, visible
subfolders and files it generated in this session. Skip hidden entries,
`node_modules` and `__pycache__`. Switching folders clears the previous
working tree. Cells run in order so each sees the previous cell's writes.

After a successful run, copy new directories and changed regular files
under the working directory to the selected folder. Keep deletions and
symbolic links off disk. Refuse to overwrite a file that was never loaded
(including the notebook) or whose size or modification time changed
since the refresh. A failed cell's partial files are discarded on refresh.

Course copies use Knuth's automatic SVG and PNG export in `figs/` and
the same `.knuth-artifacts.json` ownership record as local projects.
Keep plots from earlier exercises, leave unrelated drawings alone and
skip the namespace export to `values.json`. Drawings also travel in the
saved notebook.
