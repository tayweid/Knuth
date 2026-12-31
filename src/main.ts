// Boot: toolbar + document view + file manager + kernel, then the
// launch-queue consumer LAST — Chrome delivers queued launch files
// synchronously inside setConsumer, so everything it touches must
// already be live (hard-won Plass lesson).

import './frame-guard.ts';
import './styles.css';
import {
  SidecarKernel,
  type ConvertResult,
  type DependencyEvent,
  type DocumentResult,
  type EnvironmentEvent,
  type HeaderEvent,
  type Kernel,
  type PersistedResult,
  type RenamedResult,
  type SavedResult,
  type StatResult,
} from './kernel/kernel.ts';
import { LazyKernel } from './kernel/lazy-kernel.ts';
import { writeContract, type PathIO } from './contract.ts';
import { figurePng } from './safe-svg.ts';
import { DocumentView } from './document-view.ts';
import { plainGrammarFor } from './plain-file.ts';
import { delimiterFor } from './format/csv.ts';
import { serializeDocument, type KnuthDocument } from './format/percent.ts';
import { courseFile, offerCourseFolder } from './course-link.ts';
import { DEFAULT_DOC_NAME, FileManager, basename, dirname, isCellDocument, isNotebook, isWorkbook } from './file-manager.ts';
import { NotebookHistory } from './track-changes.ts';
import { ARTIFACT_MANIFEST, figureRefs, isFigureName, parseOwnedFigures, unnamedFigures } from './artifacts.ts';
import { Session } from './session.ts';
import { attachScrollRail } from './scroll-rail.ts';
import { cellMarks } from './rail-marks.ts';
import { menus } from './menu.ts';
import { icon } from './icons.ts';
import { Onboarding } from './onboarding.ts';
import { keepPlace } from './place.ts';
import { exportName, shownName, TABLE_ROWS, toMarkdown, type ExportCell } from './export.ts';
import { zoomColumn } from './column-zoom.ts';
import { mountFindBar } from './find-bar.ts';
import {
  answerRewinds,
  historyNote,
  inlineHistory,
  reportCellRun,
  shell,
  unsavedReporter,
  type ShellMessage,
} from './shell.ts';

// The History tile's glyph: the standard history icon, a clock face with a
// counter-clockwise arrow around its left side (Material's "history" in the
// icons' stroke) — the arc runs from nine o'clock over the top and round to
// half past seven, and an arrowhead at nine points back down it; the hands
// stand at twelve and four. Taylor asked for it by name ("the rewind clock
// one you use"): it is the glyph people already read as history, where the
// record's river it replaced had to be learned. Written whole rather than
// through icon(), because Plass's bar draws the very same string: its copy
// is HISTORY_GLYPH in plass/src/toolbar.ts, and the two stay byte-identical
// (a change is made to both). It shares a window with the Restart session
// tile's arrow round a circle (icons.ts, `restart`); the hands tell them
// apart, so they stay long (4.5 and 4 units) to read at 18 px, and the
// arrowhead sits at nine pointing down where Restart's corner is up at the
// top left. The face is centred at x 13, as Material's is, to give the
// arrowhead room inside the 24 box.
const HISTORY_GLYPH =
  '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12a8 8 0 1 1 2.34 5.66M2.2 9.8 5 12.6l2.8-2.8"/><polyline points="13 7.5 13 12 16.5 14"/></svg>';

// Restart's ring: an arrow round the status dot, always drawn (Taylor,
// 2026-10-21: "larger and always shown around the green dot"): a circle of
// radius 8 about the box's centre, so the dot sits in its middle and the
// ring turns true while a session starts, open at three o'clock where its
// arrowhead points down. ManimLive's restart dot draws the very same
// string (maniml/web/static/viewer.html); the two stay byte-identical.
const RESTART_RING =
  '<svg class="ico sp-ring" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6.6v5.4h-5.4"/><path d="M18.55 16.59A8 8 0 1 1 19.25 8.62L20 12"/></svg>';

const EXPORT_TITLE = 'Export to Markdown for Plass: the text and figures, code hidden';

function labeled(id: string, glyph: string, label: string, title: string, className = 'tb-btn'): string {
  return `<button type="button" class="${className}" id="${id}" title="${title}">${glyph}<span class="lbl">${label}</span></button>`;
}

// Zen's shape, as Plass has it (docs/ZEN-DRAFT.md): the bar across the top
// holds the document's way in and out beside the traffic lights — Open, a
// split tile as Plass's is (the folder half opens a document, ⌘O; the
// chevron half drops the recent ones, with Autosave and, where they apply,
// Get Knuth and Install at its foot: below); New window, a tile of its
// own; the name pill with the save mark, the folder and, only when
// autosave is off or the document has no file yet, Save (Taylor,
// 2026-10-17: the File menu's Save, History and Check for updates were
// each somewhere else already) and, inside Knuth.app, the History tile
// at the pill's far right, after the folder and Save (Taylor, 2026-10-17,
// as Plass has it: first "a tile on the topbar beside the address", now
// in it), the same glyph as Plass's; then Export (export.ts), right after
// the name pill as Plass's Export is, with Plass's glyph — and, at the
// right, the session pill
// (session.ts, docs/SESSION.md): Restart's ring round the status dot, the
// kernel's status, then three chips — variables, data, figures — lit when
// the session holds one (Taylor, 2026-10-21: "only indicate that something
// is there"), each opening its page of the Session column. In Knuth.app the bar is the window's title bar
// (styles.css).
const toolbar = document.getElementById('toolbar')!;
toolbar.setAttribute('aria-label', 'Document');
toolbar.innerHTML = `
  <span class="tb-split" id="open-split">
    <button type="button" class="tb-btn tb-tile" id="open-tile" title="Open… (⌘O)" aria-label="Open" aria-keyshortcuts="Meta+O">${icon('open')}<span class="lbl">Open</span></button>
    <button type="button" class="tb-btn tb-tile tb-split-more" id="recent-tile" title="Recent documents" aria-label="Recent documents">${icon('chevron')}<span class="lbl">Recent</span></button>
  </span>
  ${labeled('new-window', icon('newwindow'), 'New window', 'New window — a new document, with its own session', 'tb-btn tb-tile')}
  <div class="doc-pod" id="doc-pod"><span class="name" id="file-name" title="Click to rename">${DEFAULT_DOC_NAME}</span><span class="doc-mark" id="doc-mark" aria-hidden="true"></span><span class="doc-folder" id="doc-folder" hidden><span dir="ltr"></span></span><button type="button" class="doc-save" id="doc-save" title="Save (⌘S)" hidden>Save</button><button type="button" class="tb-btn tb-tile" id="history-tile" title="History (⇧⌘H)" aria-label="History" aria-keyshortcuts="Shift+Meta+H">${HISTORY_GLYPH}<span class="lbl">History</span></button></div>
  ${labeled('export-tile', icon('download'), 'Export', EXPORT_TITLE, 'tb-btn tb-tile')}
  <div class="tb-end">
    <button type="button" class="tb-btn sp-dot" id="restart" title="Restart session: a fresh kernel process, every cell stale" aria-label="Restart session"><span class="sp-dot-mark" aria-hidden="true"></span>${RESTART_RING}<span class="lbl">Restart</span></button>
    <div id="session-pill" role="group" aria-label="Session"><span id="kernel-status">connecting…</span><span class="sp-sep" aria-hidden="true"></span><span class="sp-chips"><button type="button" class="sp-chip" data-part="session" aria-label="Variables" aria-pressed="false">${icon('braces')}</button><button type="button" class="sp-chip" data-part="data" aria-label="Data" aria-pressed="false">${icon('table')}</button><button type="button" class="sp-chip" data-part="figures" aria-label="Figures" aria-pressed="false">${icon('figure')}</button></span></div>
  </div>
`;

// The rail down the left: the cell and run tools in their groups under a
// hairline, scrolling as one when the window is short, and the view switch
// pinned at the foot, as Zen pins its bottom icons. (The Session card opens
// from the bar's pill alone, and Restart is that pill's status dot, with
// the session it replaces: Taylor, 2026-10-17.) The captions are longer
// words than the old bar's, since there is room beside a tile; the titles are unchanged. The view switch
// is the same spot in every view, so the way in and the way out are one
// (Plass's Plain text / Paper switch); its caption names the view it
// switches TO (styles.css), and it is lit in source view.
const VIEW_TITLE = 'Switch between source and cell (or grid) view (⌘⇧E)';
const RUN_STALE_TITLE = 'Run the stale code cells in order: the edited ones and every code cell below them';
const rail = document.getElementById('rail')!;
rail.innerHTML = `
  <div class="tb-rail-groups">
    <div class="tb-rail-group" id="cells-pod" role="group" aria-label="Cells">
      ${labeled('add-code', icon('code'), 'Code cell', 'Program cell below the current one')}
      ${labeled('add-scratch', icon('scratch'), 'Scratch cell', 'Scratch cell — explores the session, never persists')}
      ${labeled('add-text', icon('text'), 'Text cell', 'Markdown text cell')}
    </div>
    <div class="tb-rule" role="separator"></div>
    <div class="tb-rail-group" id="run-pod" role="group" aria-label="Run">
      ${labeled('run-stale', icon('playstale'), 'Run stale', RUN_STALE_TITLE)}
      ${labeled('run-all', icon('playall'), 'Run all', 'Run all program cells from the top')}
      ${labeled('stop', icon('stop'), 'Stop', 'Interrupt the running cell')}
      ${labeled('clear-outputs', icon('clear'), 'Clear outputs', 'Clear every cell’s output (Esc then O clears one cell’s)')}
    </div>
  </div>
  <div class="tb-rail-foot">
    <button type="button" class="tb-btn" id="view-toggle" title="${VIEW_TITLE}">${icon('source')}<span class="lbl lbl-cells">Cells</span><span class="lbl lbl-grid">Grid</span><span class="lbl lbl-source">Source</span></button>
  </div>
`;

// A short window cuts the groups: a fade at the cut edge says the rest is
// a scroll away (styles.css). Read on scroll and resize only.
const railGroups = rail.querySelector<HTMLElement>('.tb-rail-groups')!;
const railCue = () => {
  const { scrollTop, scrollHeight, clientHeight } = railGroups;
  railGroups.classList.toggle('tb-more-above', scrollTop > 1);
  railGroups.classList.toggle('tb-more-below', scrollTop + clientHeight < scrollHeight - 1);
};
railGroups.addEventListener('scroll', railCue, { passive: true });
const railResized = new ResizeObserver(railCue);
railResized.observe(railGroups);
for (const group of railGroups.children) railResized.observe(group);

// A rail tile's caption sits to its right, fixed to the window: the groups
// scroll, and a scrolling box clips what hangs out of it. Placed when the
// tile is hovered or focused, never on the typing path.
function placeRailCaption(target: EventTarget | null, from: EventTarget | null = null) {
  const button = target instanceof Element ? target.closest<HTMLElement>('.tb-btn') : null;
  if (!button || (from instanceof Node && button.contains(from))) return;
  const rect = button.getBoundingClientRect();
  for (const label of button.querySelectorAll<HTMLElement>('.lbl')) {
    label.style.top = `${rect.top + rect.height / 2}px`;
    label.style.left = `${rect.right + 12}px`;
  }
}
rail.addEventListener('mouseover', (e) => placeRailCaption(e.target, e.relatedTarget));
rail.addEventListener('focusin', (e) => placeRailCaption(e.target));

// Plass's rule: a tool that cannot act rests, dim, rather than going away,
// so the strip reads as the rail in every view. Source and grid views (a
// plain file is always in source view) rest the cell and run tiles and
// the Session card's; the view switch rests only when there is no other
// view to switch to — a script without # %% markers, a plain file.
// aria-disabled rather than disabled: Tab walks the same tiles in every
// view. A click on a resting tile does nothing, and its caption stays
// hidden (styles.css). The body's data-view, data-cells and data-grid are
// the document view's (DocumentView.syncView); written only on change.
const CELL_TOOLS = ['add-code', 'add-scratch', 'add-text', 'run-stale', 'run-all', 'stop', 'clear-outputs', 'restart'];
function rest(tile: HTMLElement, resting: boolean) {
  if ((tile.getAttribute('aria-disabled') === 'true') === resting) return;
  if (resting) tile.setAttribute('aria-disabled', 'true');
  else tile.removeAttribute('aria-disabled');
}
function paintRail() {
  const { view, cells, grid, stale } = document.body.dataset;
  for (const id of CELL_TOOLS) rest(document.getElementById(id)!, view === 'source' || view === 'grid');
  // Run stale rests, its amber dot gone (styles.css), while nothing is
  // stale: every code cell has run since it was last edited (Taylor,
  // 2026-10-17).
  const runStale = document.getElementById('run-stale')!;
  const none = stale === '0';
  if (none) rest(runStale, true);
  const staleTitle = none ? 'Nothing is stale: every code cell has run since it was last edited' : RUN_STALE_TITLE;
  if (runStale.title !== staleTitle) runStale.title = staleTitle;
  // Export reads cells: a plain file or a workbook has none.
  const exportTile = document.getElementById('export-tile')!;
  rest(exportTile, cells !== 'true');
  const exportTitle = cells === 'true' ? EXPORT_TITLE : 'Nothing to export: this file has no # %% cells';
  if (exportTile.title !== exportTitle) exportTile.title = exportTitle;
  const toggle = document.getElementById('view-toggle')!;
  // A workbook's sheet is a grid with no source to switch to.
  const sheet = view === 'grid' && grid !== 'true';
  const alone = sheet || (view === 'source' && cells !== 'true' && grid !== 'true');
  rest(toggle, alone);
  const title = sheet
    ? 'No source view: a workbook shows as its grid'
    : alone ? 'No cell view: this file has no # %% cells' : VIEW_TITLE;
  if (toggle.title !== title) toggle.title = title;
}
new MutationObserver(paintRail).observe(document.body, {
  attributes: true,
  attributeFilter: ['data-view', 'data-cells', 'data-grid', 'data-stale'],
});
// The rail's tiles and the bar's Restart alike.
for (const frame of [rail, toolbar]) {
  frame.addEventListener('click', (e) => {
    const tile = (e.target as Element).closest('.tb-btn');
    if (tile?.getAttribute('aria-disabled') === 'true') {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
}

const $ = (id: string) => document.getElementById(id)!;
const toastEl = $('toast');
let toastTimer = 0;

/** A toast that stays until the next one replaces it, with a spinner: for
 *  work the person is waiting on (installing a package). */
function progress(text: string) {
  toastEl.textContent = text;
  toastEl.classList.add('working');
  toastEl.hidden = false;
  clearTimeout(toastTimer);
}

function toast(
  text: string,
  action?: { label: string; run: () => void; id?: string },
  options: { stay?: boolean } = {},
) {
  toastEl.classList.remove('working');
  toastEl.textContent = text;
  if (action) {
    const btn = document.createElement('button');
    btn.textContent = action.label;
    if (action.id) btn.id = action.id;
    btn.addEventListener('click', () => {
      toastEl.hidden = true;
      action.run();
    });
    toastEl.append(' ', btn);
  }
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  // `stay`: an offer the person has to see (installing a package) waits
  // until the next toast replaces it rather than timing out unseen.
  if (!options.stay) {
    // A passing message: gone when it times out — back to what uv is
    // doing, if it is still at it.
    toastTimer = window.setTimeout(() => {
      if (syncShown) progress(syncStep);
      else toastEl.hidden = true;
    }, action ? 8000 : 2500);
  }
}

// The bar's way in (menu.ts): Open's folder half opens a document; its
// chevron half drops the recent documents, then below a rule Autosave and
// Get Knuth for your Mac (hosted) and Install Knuth (when the browser
// offers installation). New window is a tile of its own; Save shows in the name pill
// when it is needed (repaintName), History as a tile at its end, and checking
// for an update the Knuth menu's (the shell's), with a toast offering to
// install one (below). Folder needs no item: Save on a homeless doc IS the
// folder grant (the browser grants the project folder for values.json and
// figs/ through a picker), and opened or launched documents get the attach
// offer when it matters.
const menu = menus();
const recentMenu = menu.create('Recent', $('recent-tile') as HTMLButtonElement);
const getMenu = menu.create('Get Knuth', $('recent-tile') as HTMLButtonElement, recentMenu);
for (const id of ['open-tile', 'new-window', 'export-tile', 'doc-save']) $(id).addEventListener('mousedown', (e) => e.preventDefault());
$('open-tile').addEventListener('click', () => void fileManager.open());
$('new-window').addEventListener('click', () => void window.open(location.pathname, '_blank'));
function saveDocument() {
  void fileManager.save();
}
$('doc-save').addEventListener('click', saveDocument);
// The recent documents: the one inherently dynamic list, loaded each time
// the menu opens.
menu.heading(recentMenu, 'Recent documents');
const recentEntries = document.createElement('div');
recentEntries.setAttribute('role', 'group');
recentEntries.setAttribute('aria-label', 'Recent documents');
recentMenu.element.append(recentEntries);
menu.divider(recentMenu);
// Autosave, checked: the document written 1.2 s after each edit
// (file-manager.ts). Off, for this document and remembered by its path,
// only ⌘S, the name pill's Save and a close write, and the dot stays red
// until then (Taylor, 2026-10-11: ManimLive reloads a manim scene's viewer
// on every write, "so it gets kind of annoying"). The project's autosave
// record (History) is the shell's and commits what is on disk, so it then
// sees those writes.
menu.item(
  recentMenu,
  'Autosave',
  () => {
    fileManager.setAutosave(!fileManager.autosave);
    toast(fileManager.autosave ? 'Autosave on' : `Autosave off for ${fileManager.name} — Save or ⌘S writes it`);
  },
  {
    checked: () => fileManager.autosave,
    title: 'Autosave — write this document to disk as you type. Off, only Save, ⌘S and closing write it (remembered for this file).',
  },
);
// The project's autosave record as a path, with a rewind: the shell's own
// page, laid over the room of this window (Taylor: "instead of a new
// window, i just want it to open in the same window in the main area"), so
// only inside Knuth.app, from the History tile at the name pill's far
// right and the shell's View › History… on the same ⇧⌘H (toggleHistory, below).
// The tile takes no focus from a click: the cell keeps it.
const historyTile = $('history-tile') as HTMLButtonElement;
historyTile.hidden = !shell;
historyTile.addEventListener('mousedown', (e) => e.preventDefault());
historyTile.addEventListener('click', () => void toggleHistory());
const ioRule = menu.divider(recentMenu);
const getItem = menu.item(recentMenu, 'Get Knuth for your Mac', () => {}, {
  id: 'get-app',
  title: 'Get Knuth for your Mac — this page runs Python in the tab; the app runs it on your computer, on your files',
  submenu: getMenu,
});
const installItem = menu.item(recentMenu, 'Install Knuth', () => {}, {
  id: 'install-app',
  title: 'Install Knuth with its own icon and window',
});
for (const item of [getItem, installItem]) item.hidden = true;
let recentRequest = 0;
recentMenu.refresh = () => {
  // The rule shows only above one of them.
  ioRule.hidden = [getItem, installItem].every((item) => item.hidden);
  const request = ++recentRequest;
  const hint = menu.hint(recentEntries, 'Loading recent documents…');
  hint.setAttribute('role', 'status');
  recentEntries.replaceChildren(hint);
  void fileManager.recents().then((entries) => {
    if (request !== recentRequest) return;
    if (!entries.length) {
      hint.textContent = 'Your saved documents will appear here.';
      return;
    }
    recentEntries.replaceChildren();
    for (const entry of entries) {
      menu.item(recentEntries, entry.name, () => void fileManager.openRecent(entry), { title: entry.path ?? entry.name });
    }
  }).catch(() => {
    if (request === recentRequest) hint.textContent = 'Recent documents could not be loaded.';
  });
};

const status = $('kernel-status');
const onboarding = new Onboarding(
  $('onboarding'),
  $('install-app') as HTMLButtonElement,
);
// The install click is what gives Knuth its own icon and a tab-less window.
// It is optional, so it lives at the Recent menu's foot — but an item nobody
// notices is the same as no offer at all. Surface it once, when the app is
// working and the browser says it can be installed.
const INSTALL_OFFERED = 'knuth-install-offered';
function offerInstall() {
  if (installItem.hidden || document.body.inert || $('course-folder') || localStorage.getItem(INSTALL_OFFERED)) return;
  window.setTimeout(() => {
    // The student may have started editing or installed from the address
    // bar during the delay. Never replace a Save or permission prompt.
    if (installItem.hidden || $('course-folder') || !toastEl.hidden || localStorage.getItem(INSTALL_OFFERED)) return;
    localStorage.setItem(INSTALL_OFFERED, '1');
    toast('Install Knuth for its own icon and window', {
      id: 'install-chip', label: 'Install', run: () => installItem.click(),
    });
  }, toastEl.hidden ? 1200 : 3000);
}
window.addEventListener('beforeinstallprompt', offerInstall);
function hideInstallOffer() {
  if ($('install-chip')) toastEl.hidden = true;
}
installItem.addEventListener('click', hideInstallOffer);
window.addEventListener('appinstalled', hideInstallOffer);

// Knuth.app (APP.md): the shell opens this page with ?open=<absolute path>
// and answers requests over the Claerbout protocol (shell.ts). A plain
// browser tab has no shell and keeps the File System Access flow.
const openParam = new URLSearchParams(window.location.search).get('open');
function askShell<T>(message: ShellMessage): Promise<T | null> {
  return shell ? shell.request<T>(message) : Promise.resolve(null);
}
function askShellPath(message: ShellMessage): Promise<string | null> {
  return shell ? shell.pickPath(message) : Promise.resolve(null);
}
/** The History tile and the shell's View › History…, one path (shell.ts,
 *  inlineHistory): the shell lays the History page
 *  over the room's box and the tile is pressed while it is up, by the
 *  shell's word; again, and it goes. Where there is no view the toast says
 *  why (historyNote). An older shell answers null: it has no view, so
 *  after saying so the tile goes.
 *
 *  The view is the shell's, above everything this page draws in the room.
 *  So whatever acts in the room puts it away first: Open and its
 *  chevron (whose menu opens down over the room), New window, a rail tile,
 *  the session pill. The bar
 *  above stays as it is, and Escape here (the bar holding the focus) puts
 *  it away as Escape in the view does. The room's box is measured on a
 *  ResizeObserver (the window's size; the scroll rail's gutter coming or
 *  going, which narrows the room by 12 px) and on the window's resize
 *  (a zoom step). The Session column is away while the view is up
 *  (:root.history-up): the room is whole for it, measured after the
 *  column has gone (opening), and the column comes back on close. */
const room = $('layout');
let focusUnder: HTMLElement | null = null;
const historyView = shell
  ? inlineHistory(shell, {
    room: () => room.getBoundingClientRect(),
    opening: () => document.documentElement.classList.add('history-up'),
    paint: (shown) => {
      historyTile.setAttribute('aria-pressed', String(shown));
      document.documentElement.classList.toggle('history-up', shown);
      // Under the view nothing holds the focus, so a key pressed in this
      // page while it is up edits no hidden cell; it comes back on close.
      if (shown) {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body && room.contains(active)) {
          focusUnder = active;
          active.blur();
        }
      } else if (focusUnder) {
        if (focusUnder.isConnected && document.activeElement === document.body) focusUnder.focus({ preventScroll: true });
        focusUnder = null;
      }
    },
    answered: (answer) => {
      if (answer === null) historyTile.hidden = true;
      // No view came: the Session column comes back.
      if (!(answer as { opened?: unknown } | null)?.opened && !historyView?.shown) document.documentElement.classList.remove('history-up');
      const note = historyNote(answer);
      if (note) toast(note);
    },
  })
  : null;
function toggleHistory(): Promise<void> {
  return historyView ? historyView.toggle() : Promise.resolve();
}
if (historyView) {
  historyTile.setAttribute('aria-pressed', 'false');
  new ResizeObserver(() => historyView.moved()).observe(room);
  window.addEventListener('resize', () => historyView.moved());
  for (const id of ['open-split', 'new-window', 'rail', 'session-pill']) {
    $(id).addEventListener('pointerdown', () => historyView.close(), true);
  }
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !historyView.shown || event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, [contenteditable="true"]')) return;
    historyView.close();
  });
}
// Page failures reach the shell's log, which is what "Show Log" opens when
// someone asks why the window is blank.
if (shell) {
  const report = shell;
  window.addEventListener('error', (event) => {
    report.notify({ type: 'error', message: String(event.message) });
  });
  window.addEventListener('unhandledrejection', (event) => {
    report.notify({ type: 'error', message: String((event as PromiseRejectionEvent).reason) });
  });
}

// The kernel must start in the document's folder and in the document's
// own environment (ENVIRONMENT.md), and it attaches before the document
// opens: take both from the URL, else from the session stash a reload is
// about to restore.
function stashedPaths(): { root: string | null; path: string | null } {
  try {
    const raw = sessionStorage.getItem('knuth-doc');
    const snap = raw ? (JSON.parse(raw) as { root?: unknown; path?: unknown }) : {};
    return {
      root: typeof snap.root === 'string' ? snap.root : null,
      path: typeof snap.path === 'string' ? snap.path : null,
    };
  } catch {
    return { root: null, path: null };
  }
}
const stashed = stashedPaths();
const initialRoot = openParam ? dirname(openParam) : stashed.root;
const initialDocument = openParam ?? stashed.path;

// Served from loopback, an engine is behind this page and owns the session.
// Served from the web, there is no engine and never will be, so the preview
// runs Python in the tab instead (SAME_ORIGIN.md, "Pyodide in the
// preview"). The Pyodide backend is imported only in that case: the local
// app should not carry a runtime it will never load. `?python=browser`
// forces the in-tab backend anywhere, for testing the preview locally.
const servedLocally = ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname);
const pythonInBrowser =
  !servedLocally || new URLSearchParams(window.location.search).get('python') === 'browser';

// The session's surroundings, as the engine reports them: which Python a
// document runs on, a package being installed for a cell, the header the
// engine rewrote. Toasts and the status pill; never receipts.
let environmentSyncing = false;
// The "Setting up…" toast: its latest step, and whether it is up yet.
let syncStep = '';
let syncShown = false;
let syncTimer = 0;
/** The file uv manages for this session: the document, or its scratch
 *  stand-in when the document has no header yet. */
let environmentDocument: string | null = null;
let lastEnvironment: EnvironmentEvent | null = null;
let fallbackToldFor: string | null = null;
// A document that declares packages but runs on the system Python
// deserves a word; one without a header is just a document. The event
// can arrive before the document has opened (a launch attaches first),
// so the open also asks.
function reportFallback() {
  const event = lastEnvironment;
  if (!event || event.state !== 'fallback' || !event.reason) return;
  if (!fileManager?.path || event.document !== fileManager.path || !fileManager.hasHeader) return;
  if (fallbackToldFor === event.document) return;
  fallbackToldFor = event.document;
  toast(`Running on the system Python: ${event.reason}`);
}
const listeners = {
  onEnvironment: (event: EnvironmentEvent) => {
    const wasSyncing = environmentSyncing;
    environmentSyncing = event.state === 'syncing';
    if (event.state === 'syncing') {
      status.textContent = 'preparing environment…';
      status.title = 'uv is setting up this document’s packages';
      status.className = 'working';
      // What uv is doing, step by step: never just a spinner. Only once it
      // has taken a moment — a built environment syncs in a blink, and a
      // toast flashing on every window would be noise.
      syncStep = `Setting up packages${event.detail ? ': ' + event.detail : '…'}`;
      if (syncShown) progress(syncStep);
      else if (!syncTimer) {
        syncTimer = window.setTimeout(() => {
          syncShown = true;
          progress(syncStep);
        }, 1000);
      }
      return;
    }
    clearTimeout(syncTimer);
    syncTimer = 0;
    if (wasSyncing && syncShown && toastEl.classList.contains('working')) toastEl.hidden = true;
    syncShown = false;
    lastEnvironment = event;
    environmentDocument = event.managed ? event.document : null;
    if (kernelState === 'ready') paintKernelReady();
    reportFallback();
  },
  onDependency: (event: DependencyEvent) => {
    // Only downloads are reported: the rerun says the rest.
    if (event.state === 'installing') {
      progress(`Downloading ${event.distribution}${event.detail ? ': ' + event.detail : '…'}`);
    }
    else if (event.state === 'installed') toastEl.hidden = true;
    else toast(`Could not download ${event.distribution}: ${event.error ?? 'unknown error'}`);
  },
  onHeader: (event: HeaderEvent) => {
    if (!fileManager) return;
    if (event.path !== null && event.path === fileManager.path) {
      // The engine rewrote this very file: adopt it.
      fileManager.spliceHeader(event.lines, event.modified ?? undefined);
    } else if (event.path === null || event.path === environmentDocument) {
      // The session's scratch environment: the text carries it to disk.
      fileManager.spliceHeader(event.lines, undefined, true);
    }
  },
};
// Which Python this is, in words, on the pill itself (APP.md): the one
// in the window, one uv installed, or — from a terminal's `knuth app` —
// whatever Python the engine was started with.
let pythonName = pythonInBrowser ? 'Pyodide' : 'Python';
let environmentTitle = pythonInBrowser
  ? 'Pyodide: Python running inside this window, loaded from the web'
  : 'Connected to the local Python engine';
function paintKernelReady() {
  status.textContent = pythonName;
  status.title = environmentTitle;
  status.className = 'ok';
}
function rememberEnvironment(event: EnvironmentEvent) {
  const fromUv = event.managed || /\/(engine\/bin|uv\/python)\//.test(event.python);
  pythonName = fromUv ? 'uv' : 'Python';
  environmentTitle = event.managed
    ? `${event.python}\nThis document's own environment, built by uv from its header`
    : `${event.python}${event.reason ? '\n' + event.reason : ''}`;
}

type OnState = (state: Parameters<typeof onboarding.setState>[0], resumed?: boolean) => void;
function makeKernel(onState: OnState): Kernel {
  if (!pythonInBrowser) {
    return new SidecarKernel(undefined, onState, {
      root: initialRoot,
      document: initialDocument,
      // The latest stash: current within a keystroke's debounce, and there
      // before the document is restored on a relaunch.
      documentText: () => {
        try {
          const raw = sessionStorage.getItem('knuth-doc');
          const text = raw ? (JSON.parse(raw) as { text?: unknown }).text : null;
          return typeof text === 'string' ? text : null;
        } catch {
          return null;
        }
      },
      listeners: {
        ...listeners,
        onEnvironment: (event) => {
          if (event.state !== 'syncing') rememberEnvironment(event);
          listeners.onEnvironment(event);
        },
      },
    });
  }
  const pending = import('./kernel/pyodide-kernel.ts').then(
    ({ PyodideKernel }) => new PyodideKernel(onState, listeners, () => shell ? null : fileManager?.dir ?? null),
  );
  return new LazyKernel(pending, onState);
}

// With the shell present and no engine (Python in the tab), the shell is
// the file system: the same file manager hooks, answered by the app
// instead of files.py. The contract is then written by the page through
// the shell (contract.ts), since a kernel in the tab has no folder.
const filesViaShell = !!shell && pythonInBrowser;
// Opening, though, is always the shell's when there is one: the engine
// answers only once the session's environment is built, which for a
// document with packages uv must download can take minutes, and the
// document should be on screen meanwhile. (Saving stays with the engine,
// which gives a new file its header.)
const opensViaShell = !!shell;

// The hosted preview is the front door: it runs Python in the tab, and
// the real thing is one click away — a download, or a line for the
// terminal that never meets the Gatekeeper prompt (APP.md). Every deploy
// publishes the app beside this page, so both are this page's version.
const APP_ZIP = 'https://knuth.tayweid.io/app/Knuth.app.zip';
const APP_LINE = 'curl -fsSL https://knuth.tayweid.io/install | bash';
const ENGINE_LINE =
  'python3 -m pip install --upgrade --force-reinstall "knuth @ https://github.com/tayweid/knuth/archive/refs/heads/main.zip#subdirectory=python"';
// Recent's Get Knuth for your Mac, on the hosted demo only (Plass's Get
// Plass): served by an engine or inside Knuth.app there is nothing to get.
getItem.hidden = servedLocally || !!shell;
/** A line for the terminal onto the clipboard, or into the toast to copy
 *  by hand when the clipboard says no. */
function copyLine(line: string, done: string) {
  void navigator.clipboard.writeText(line).then(
    () => toast(done),
    () => toast(line),
  );
}
menu.back(getMenu, 'File');
menu.heading(getMenu, 'Knuth for your Mac');
menu.hint(getMenu, 'This page runs Python in the tab. The app runs it on your computer, on your own files, with your own packages. For Macs with Apple silicon.');
menu.item(getMenu, 'Download Knuth.app', () => void window.open(APP_ZIP, '_blank', 'noopener'), {
  title: 'Download Knuth.app (a zip; unzip and drag to Applications)',
});
menu.hint(getMenu, 'Unzip and drag to Applications. The first launch is refused once because the app is not signed with Apple: open System Settings → Privacy & Security and click Open Anyway. Then it gets Electron, the window it runs in — shared with Plass or ManimLive if you have one, otherwise a 130 MB download, once.');
menu.item(getMenu, 'Copy the install line', () => copyLine(APP_LINE, 'Install line copied — paste it in Terminal'), {
  title: 'The terminal way: no prompt, since only browser downloads are quarantined',
});
menu.hint(getMenu, APP_LINE).classList.add('tb-menu-line');
menu.divider(getMenu);
menu.heading(getMenu, 'Windows or Linux');
menu.hint(getMenu, 'The engine, from pip; then knuth app opens this page from your own computer.');
menu.item(getMenu, 'Copy the pip line', () => copyLine(ENGINE_LINE, 'pip line copied — paste it in a terminal'), {
  title: 'Install the engine with pip',
});
menu.hint(getMenu, ENGINE_LINE).classList.add('tb-menu-line');
// Both browser versions can install. Only the engine's local app registers
// file handlers. Inside Knuth.app there is nothing to install.
if (!shell) {
  const link = document.createElement('link');
  link.rel = 'manifest';
  link.href = servedLocally ? './manifest.webmanifest' : './hosted.webmanifest';
  document.head.append(link);
}

// Knuth.app updating itself (the shell's update.js): checking is the
// Knuth menu's Check for Updates… (the shell's own, so no File item:
// Taylor, 2026-10-17). Once the shell says a newer build is out — asked,
// or by itself after launch — a toast offers it, and its Install has the
// shell download that build, swap it in and relaunch, with the steps in
// the toast; this window is reopened on its document.
if (shell) {
  const host = shell;
  type UpdateStep = import('./shell.ts').UpdateStep;
  const built = (step: UpdateStep) => (step.latest?.built ? ` (built ${step.latest.built.slice(0, 10)})` : '');
  const install = () => host.notify({ type: 'update', action: 'install' });
  host.on('update', (detail) => {
    const step = (detail ?? {}) as UpdateStep;
    switch (step.state) {
      case 'available':
        toast(`A new Knuth is available${built(step)}`, { label: 'Install', run: install }, { stay: true });
        break;
      case 'downloading':
      case 'unpacking':
      case 'completing':
      case 'installing':
        progress(step.text ?? 'Updating Knuth…');
        break;
      case 'ready':
        progress(step.text ?? 'Knuth relaunches now…');
        break;
      case 'failed':
        toast(`Could not update Knuth: ${step.text ?? 'unknown error'}`, { label: 'Try again', run: install });
        break;
      default:
        break;
    }
  });
}

let hadSession = false;
let kernelState: Parameters<typeof onboarding.setState>[0] = 'connecting';
/** Built once the document view is (below); the kernel's callbacks may
 *  run before then. */
let session: Session | undefined;
const kernel = makeKernel((state, resumed) => {
  kernelState = state;
  onboarding.setState(state);
  shell?.notify({ type: 'status', state });
  if (state === 'ready') {
    if (!environmentSyncing) paintKernelReady();
    if (resumed && !hadSession) {
      // Reloaded tab reattached to its living session.
      toast('Session resumed');
    } else if (!resumed && hadSession) {
      // Genuinely fresh process behind us (restart, grace expired, …).
      docView.markAllStale();
      session?.restarted();
      // Opening an .ipynb can finish before its Python restart. Keep
      // the button for reconnecting a folder or restoring write access.
      if (toastEl.hidden || !toastEl.querySelector('button')) toast('Kernel session reset');
    }
    hadSession = true;
    void session?.refresh();
  } else if (state === 'down') {
    status.textContent = 'Python engine unavailable';
    status.title = 'Run: knuth app';
    status.className = 'bad';
  } else if (state === 'incompatible') {
    status.textContent = 'kernel/app versions do not match';
    status.title = 'Update and restart the Knuth agent, then reload the app';
    status.className = 'bad';
  } else if (state === 'busy') {
    status.textContent = 'too many sessions open';
    status.title = 'Close another Knuth window, or restart the engine';
    status.className = 'bad';
  } else if (state === 'kernel_failed') {
    status.textContent = 'Python could not start';
    status.title = 'The engine is running; starting Python for this window failed';
    status.className = 'bad';
  } else {
    status.textContent = 'connecting…';
    status.className = '';
  }
  session?.statusChanged();
});

let fileManager: FileManager;

// Closing with unsaved work (shell.ts, unsavedReporter; claerbout's README,
// "The protocol"): the shell is told, whenever it changes, whether
// closing now would lose work, and asks before it does — a document with a
// file is written quietly and the window goes; one with no file gets the
// shell's Save… / Don't Save / Cancel. A new document nobody has written in
// closes without asking. Reported on every name/dirty change (repaintName)
// and every edit, since an edit can turn an empty new document into one
// with something in it while it is already dirty.
const closeGuard = unsavedReporter(shell);
function reportUnsaved() {
  if (!fileManager) return;
  closeGuard.report({ ...fileManager.closeState(), name: fileManager.name });
}
// A plain tab has no shell to ask: Chrome's own "Leave site?" does, while
// closing would lose work. Never inside the shell, whose window would then
// refuse to close without a word (Electron shows no beforeunload dialog),
// even under an older shell that does not guard. Knuth's tab never reloads
// itself, so nothing deliberate needs to pass it.
if (!shell) {
  window.addEventListener('beforeunload', (event) => {
    if (!fileManager?.closeState().unsaved) return;
    event.preventDefault();
    event.returnValue = '';
  });
}
// A file dropped where no editor takes it would navigate the window to the
// file: a tab leaves the document, and the shell, which refuses that
// navigation, may forget what the page told it about closing. Knuth opens
// documents by path, never by a drop on the page (claerbout's `openBy`),
// so such a drop is refused; an editor's own drop (CodeMirror, the prose
// cells) has already been handled, and is left alone.
const carriesFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files');
const inEditor = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest('[contenteditable="true"], input, textarea');
window.addEventListener('dragover', (event) => {
  if (event.defaultPrevented || !carriesFiles(event) || inEditor(event.target)) return;
  event.preventDefault();
  event.dataTransfer!.dropEffect = 'none';
});
window.addEventListener('drop', (event) => {
  if (event.defaultPrevented || !carriesFiles(event)) return;
  event.preventDefault();
});

/** A notebook's translation through the one converter (ipynb.py), waiting
 *  briefly for a kernel that is still connecting (a launch reads at boot). */
async function whenReady(): Promise<void> {
  for (let waited = 0; !kernel.isReady && waited < 8000; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
async function notebookText(raw: string): Promise<ConvertResult | null> {
  await whenReady();
  return kernel.convert(raw);
}
async function notebookJson(
  text: string,
  base: string | null,
  figures?: Record<string, string>,
): Promise<ConvertResult | null> {
  await whenReady();
  // Also embed drawings so the .ipynb can travel on its own.
  if (pythonInBrowser && !shell && !figures) {
    const refs = figureRefs(text);
    if (refs.length) {
      const artifacts = await kernel.artifacts(unnamedFigures(text));
      figures = {};
      for (const ref of refs) {
        const svg = artifacts?.figures[ref.slice('figs/'.length, -'.svg'.length)];
        if (svg) figures[ref] = svg;
      }
    }
  }
  return kernel.toNotebook(text, base, figures);
}

interface ShellFile {
  path?: string;
  name?: string;
  text?: string;
  modified?: number | null;
  error?: string;
}

async function shellOpen(path: string): Promise<DocumentResult | null> {
  const reply = await askShell<ShellFile>({ type: 'read', path });
  if (!reply) return null;
  if (reply.error || typeof reply.text !== 'string') {
    return { error: reply.error ?? 'the file could not be read' };
  }
  let text = reply.text;
  if (isNotebook(path)) {
    // A notebook's cells as percent text under its own path, exactly as
    // the engine reads one (files.py); shellSave writes them back.
    const converted = await notebookText(text);
    if (!converted) return { error: 'a notebook needs Python, which is still loading' };
    if (typeof converted.text !== 'string') return { error: converted.error ?? 'it is not a notebook' };
    text = converted.text;
  }
  return {
    path: reply.path ?? path,
    name: reply.name ?? basename(path),
    text,
    modified: reply.modified ?? null,
  };
}

/** The shell's write, a notebook's text merged into the JSON its file
 *  holds now (as files.py's save does). */
async function shellSave(path: string, text: string): Promise<SavedResult | null> {
  if (isNotebook(path)) {
    const now = await askShell<ShellFile>({ type: 'read', path });
    // A notebook holds its figures inside itself: the figs/ files its
    // output lines name, once the folder has them (as files.py reads them).
    const figures: Record<string, string> = {};
    for (const ref of figureRefs(text)) {
      const svg = await shellIO.read(`${dirname(path)}/${ref}`);
      if (svg !== null) figures[ref] = svg;
    }
    const made = await notebookJson(text, now && !now.error && typeof now.text === 'string' ? now.text : null, figures);
    if (!made) return null; // Python is still loading: the next change retries
    if (typeof made.text !== 'string') return { error: made.error ?? 'the notebook could not be written' };
    text = made.text;
  }
  return askShell<SavedResult>({ type: 'write', path, text });
}

/** An Excel workbook opens through the engine, which alone reads one
 *  (python/knuth/workbook.py; the shell reads text), waiting as a launch's
 *  open does for an engine still connecting or building its environment.
 *  `sheet` names which; the reply says which it is and lists the rest.
 *  A notebook opens the same way: the engine reads its file whole, with
 *  outputs too large for a frame from the page (python/knuth/ipynb.py). */
async function openByEngine(path: string, sheet?: string): Promise<DocumentResult | null> {
  for (let waited = 0; !kernel.isReady && (waited < 8000 || environmentSyncing); waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return kernel.openPath(path, sheet);
}

// Documents by path: the engine's files.py, or the shell when Python runs
// in the tab. One shape, two answerers.
const files = filesViaShell
  ? {
      open: async (path: string): Promise<DocumentResult | null> =>
        isWorkbook(path)
          ? { error: "an Excel workbook opens with uv's Python (Knuth › Choose Python…), not Pyodide's" }
          : shellOpen(path),
      save: shellSave,
      stat: (path: string) => askShell<StatResult>({ type: 'stat', path }),
      rename: async (path: string, name: string): Promise<RenamedResult | null> =>
        // The shell moves a file as it is; the engine's rename rewrites
        // one whose new name makes it a notebook, or stops it being one.
        isNotebook(path) !== isNotebook(name)
          ? { error: "a notebook changes to or from .ipynb with uv's Python (Knuth › Choose Python…), not Pyodide's" }
          : askShell<RenamedResult>({ type: 'rename', path, name }),
    }
  : {
      open: (path: string, sheet?: string) =>
        isWorkbook(path) || isNotebook(path)
          ? openByEngine(path, sheet)
          : opensViaShell ? shellOpen(path) : kernel.openPath(path),
      save: (path: string, text: string) => kernel.savePath(path, text),
      stat: (path: string) => kernel.statPath(path),
      rename: (path: string, name: string) => kernel.renamePath(path, name),
    };

const shellIO: PathIO = {
  exists: async (path) => {
    const reply = await askShell<StatResult>({ type: 'stat', path });
    if (!reply || reply.error) throw new Error(`Could not check ${path}`);
    return reply.modified !== null;
  },
  writePng: async (path, svg) => {
    const png = new Uint8Array(await (await figurePng(svg)).arrayBuffer());
    const reply = await askShell<ShellFile>({ type: 'write', path, png });
    return !!reply && !reply.error;
  },
  read: async (path) => {
    const reply = await askShell<ShellFile>({ type: 'read', path });
    return reply && !reply.error && typeof reply.text === 'string' ? reply.text : null;
  },
  write: async (path, text) => {
    const reply = await askShell<ShellFile>({ type: 'write', path, text });
    return !!reply && !reply.error;
  },
  remove: async (path) => {
    const reply = await askShell<ShellFile>({ type: 'remove', path });
    return !!reply && !reply.error;
  },
};

/** The unnamed figures the document's output lines still name: what a
 *  write of the folder keeps of them (session.py, artifacts). */
const shownFigures = () => unnamedFigures(serializeDocument(docView.doc));

const tracking = new NotebookHistory(shell, (notice) => window.setTimeout(() => toast(notice), 0));
let historyFile: string | null | undefined;
let writtenFigures: string[] = [];

async function historyMembers(path: string, text: string, names: readonly string[], courseCopy: boolean) {
  const paths = [basename(path)];
  if (isCellDocument(path)) {
    if (!courseCopy) paths.push('values.json');
    const figures = new Set([...figureRefs(text), ...names.filter(isFigureName).map((name) => `figs/${name}.svg`)]);
    if (figures.size) {
      const manifest = parseOwnedFigures(await shellIO.read(`${dirname(path)}/${ARTIFACT_MANIFEST}`) || '{}');
      for (const figure of figures) {
        paths.push(figure);
        const name = figure.slice('figs/'.length, -'.svg'.length);
        if (manifest.pngs.has(name)) paths.push(`figs/${name}.png`);
      }
    }
  }
  return { document: path, courseCopy, paths };
}

function updateHistoryFile() {
  if (!shell || restoring || historyFile === fileManager.path) return;
  const path = fileManager.path;
  historyFile = path;
  writtenFigures = [];
  const text = path && isCellDocument(path) ? serializeDocument(docView.doc) : '';
  const course = fileManager.courseCopy;
  void tracking.opened(path, () => historyMembers(path!, text, [], course)).then(() => {
    if (!tracking.enabled) return;
    historyTile.title = 'Knuth Track Changes (⇧⌘H)';
    historyTile.setAttribute('aria-label', 'Knuth Track Changes');
    historyTile.querySelector('.lbl')!.textContent = 'Knuth Track Changes';
  });
}

async function savePath(path: string, text: string, purpose?: 'document') {
  // Both notebook converters embed SVGs from the folder. Wait before
  // opening the write bracket, so the artifact writer can finish.
  if (isNotebook(path)) await foldersWritten();
  if (!shell || !purpose) return files.save(path, text);
  const names = path === historyFile ? writtenFigures : [];
  const course = fileManager.courseCopy;
  return tracking.write(() => historyMembers(path, text, names, course), 'Saved', () => files.save(path, text));
}

async function persistContract(): Promise<PersistedResult | null> {
  const path = fileManager.path;
  if (!shell || !path || !isCellDocument(path)) return writeSessionFiles();
  const text = serializeDocument(docView.doc);
  const previous = writtenFigures;
  const course = fileManager.courseCopy;
  const reason = ranCells.length ? `Cell run [${ranCells.join(', ')}]${ranRaised ? ' (error)' : ''}` : 'Saved outputs';
  return tracking.write(async (result?: PersistedResult) => {
    const names = result?.figures ?? previous;
    if (result?.figures && fileManager.path === path) writtenFigures = names;
    return historyMembers(path, text, names, course);
  }, reason, () => fileManager.path === path ? writeSessionFiles() : Promise.resolve(null));
}

async function writeSessionFiles(): Promise<PersistedResult | null> {
  if (!filesViaShell) return kernel.persist(shownFigures());
  const root = fileManager.root;
  if (!root) return null;
  const artifacts = await kernel.artifacts(shownFigures());
  if (!artifacts) return null;
  try {
    await writeContract(root, artifacts.values, artifacts.figures, shellIO);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  return {
    root,
    values: Object.keys(artifacts.values).length,
    figures: Object.keys(artifacts.figures).sort(),
  };
}

// After program cells run, mirror the session into the project folder
// (values.json + figs/). Debounced so a run-all writes once at the end.
// With no folder attached, the offer resurfaces here (throttled) — this
// is the moment the folder actually matters.
let artifactsTimer = 0;
let folderOfferAt = 0;
/** Resolves once the write the debounce is holding has landed; a write
 *  scheduled again before then is the same promise. What the autosave
 *  report of a run waits for (below). */
let artifactsSettled: Promise<void> = Promise.resolve();
let artifactsLanded: (() => void) | null = null;
/** The folder's write a run has scheduled, landed — or five seconds, when
 *  it waits behind a cell still running. */
function foldersWritten(): Promise<unknown> {
  return Promise.race([artifactsSettled, new Promise((resolve) => setTimeout(resolve, 5000))]);
}
function scheduleArtifacts(write: () => Promise<unknown>) {
  clearTimeout(artifactsTimer);
  if (!artifactsLanded) {
    artifactsSettled = new Promise((resolve) => {
      artifactsLanded = resolve;
    });
  }
  artifactsTimer = window.setTimeout(() => {
    const landed = artifactsLanded;
    artifactsLanded = null;
    void write().finally(() => landed?.());
  }, 300);
}
function syncArtifacts() {
  if (fileManager?.courseCopy && !fileManager.dir) return;
  if (fileManager?.path || (fileManager?.root && fileManager.inShell)) {
    // By path, the contract goes into the document's folder: written by
    // the kernel, or by the page through the shell.
    const path = fileManager.path;
    const root = fileManager.root;
    scheduleArtifacts(async () => {
      if (fileManager.path === path && fileManager.root === root) await fileManager.persist();
    });
    return;
  }
  if (fileManager?.inShell) {
    // In the app, a document without a path has no folder yet: saving it
    // is what gives values.json and figs/ their home.
    if (Date.now() - folderOfferAt > 300_000) {
      folderOfferAt = Date.now();
      toast('Save the document to give values.json and figs/ a home', {
        label: 'Save',
        run: () => void fileManager.save(),
      });
    }
    return;
  }
  if (!fileManager?.dir) {
    if (Date.now() - folderOfferAt > 300_000) {
      folderOfferAt = Date.now();
      toast('values.json and figs/ have nowhere to go yet', {
        label: 'Attach folder',
        run: attachProjectFolder,
      });
    }
    return;
  }
  const dir = fileManager.dir;
  scheduleArtifacts(async () => {
    if (dir !== fileManager.dir) return;
    const artifacts = await kernel.artifacts(shownFigures());
    if (artifacts && dir === fileManager.dir) await fileManager.writeArtifacts(artifacts.values, artifacts.figures);
  });
}

function attachProjectFolder() {
  void fileManager.attachFolder().then((ok) => {
    if (ok) {
      syncArtifacts();
      docView.hydrateAll();
    }
  });
}

// Structural changes the editors' own history cannot undo (deleted cell,
// plain file converted to cells) get one immediate Cmd-Z lifeline,
// wherever focus is.
let pendingRestore: (() => void) | null = null;
let restoreTimer = 0;

// Resolve a figs/<name>.svg receipt against the project folder: by path
// through the engine, else through the attached directory handle.
async function loadFigureFromDir(path: string): Promise<string | null> {
  if (fileManager?.root) {
    const reply = await files.open(`${fileManager.root}/${path}`);
    return reply && !reply.error && typeof reply.text === 'string' ? reply.text : null;
  }
  const dir = fileManager?.dir;
  if (!dir) return null;
  try {
    const [folder, file] = path.split('/');
    const figsDir = await dir.getDirectoryHandle(folder);
    const handle = await figsDir.getFileHandle(file);
    return await (await handle.getFile()).text();
  } catch {
    return null;
  }
}

/** A change the editors' own undo does not cover as one step (a cell
 *  deleted or moved, a Replace All): for a while, ⌘Z takes it back. */
function offerRestore(restore: () => void, message: string) {
  pendingRestore = restore;
  clearTimeout(restoreTimer);
  restoreTimer = window.setTimeout(() => (pendingRestore = null), 15000);
  toast(message);
}

const docView = new DocumentView(
  $('sheet'),
  kernel,
  () => {
    fileManager?.noteChange();
    reportUnsaved();
  },
  syncArtifacts,
  (run) => session?.ran(run),
  offerRestore,
  loadFigureFromDir,
);

// The session (session.ts, docs/SESSION.md): every run's receipt, beside
// the cell and then up into the pill; a chip at each cell that made
// something; the Session card from the pill. Built after docView, which
// it reads cells from (and which reports runs to it).
session = new Session(kernel, docView, {
  ready: () => kernelState === 'ready',
  showOnboarding: () => onboarding.show(),
  folderOutputs: () => {
    if (fileManager?.courseCopy) return fileManager.dir ? 'figures' : null;
    return fileManager?.path || (fileManager?.root && fileManager.inShell) || fileManager?.dir ? 'all' : null;
  },
});
docView.decorate = (id, row) => session?.decorate(id, row);
docView.onDocument = () => session?.documentChanged();

// Find and replace (find-bar.ts): ⌘F over the cells, the source view or
// the grid. Not while the history view has the room, nor over a table
// opened large, which has a Find of its own (viewers.ts).
const findBar = mountFindBar({
  surfaces: () => docView.findSurfaces(),
  undoable: offerRestore,
  available: () =>
    !document.body.inert &&
    !$('course-folder') &&
    !document.documentElement.classList.contains('history-up') &&
    !document.querySelector('.viewer.large'),
});
docView.onFind = () => findBar.touched();

// The scroll rail in the frame's gutter (scroll-rail.ts, Plass's rail, with
// Knuth's marks from rail-marks.ts): the cells and what the session says a
// run left. It watches the column's size itself; a run starting or ending
// changes a tick's colour without a size, so the runs tell it (onRunDone,
// below), as does the cursor moving to another cell and the view switch.
// Typing writes nothing to it.
// Export (export.ts): the document as Markdown for Plass, code hidden,
// written beside the document as R Markdown's knit writes beside the .Rmd.
// A code cell that ends by showing a table by name gets the table's first
// rows from the session; its figures are the ones under it now.
async function exportMarkdown() {
  const cells: ExportCell[] = [];
  for (const cell of docView.exportCells()) {
    if (cell.kind === 'text') {
      cells.push(cell);
      continue;
    }
    const name = kernelState === 'ready' ? shownName(cell.code) : null;
    const shown = name ? await kernel.table(name, 0, TABLE_ROWS) : null;
    const table = shown && !shown.error && shown.columns && shown.rows
      ? { columns: shown.columns, index: shown.index ?? [], rows: shown.rows, total: shown.total_rows ?? shown.rows.length }
      : null;
    cells.push({ ...cell, table });
  }
  const text = toMarkdown(cells);
  const name = exportName(fileManager.name);
  const stale = docView.staleCount > 0 ? ' Some cells are stale: run them for their latest figures.' : '';
  const done = (result: Awaited<ReturnType<FileManager['writeBeside']>>) => {
    if (result === 'written') toast(`Exported ${name} beside ${fileManager.name}: open it in Plass to make the PDF.${stale}`);
    else if (result === 'downloaded') toast(`Downloaded ${name}: open it in Plass to make the PDF.${stale}`);
    else if (result === 'exists') {
      toast(`${name} is already there, perhaps edited in Plass since`, {
        label: 'Replace',
        run: () => void fileManager.writeBeside(name, text, true).then(done),
      }, { stay: true });
    }
  };
  done(await fileManager.writeBeside(name, text));
}
$('export-tile').addEventListener('click', () => {
  if ($('export-tile').getAttribute('aria-disabled') !== 'true') void exportMarkdown();
});

const scrollRail = attachScrollRail(cellMarks(docView, (id) => session?.tables(id) ?? []), $('doc'), $('sheet'));
docView.onOutputsCleared = () => scrollRail.cells();
let activeCellRuns = 0;
docView.onRunStart = (id) => {
  if (tracking.enabled && fileManager.rewinding) {
    toast('Wait for Track Changes to finish restoring before running a cell.');
    return false;
  }
  activeCellRuns++;
  session?.runStarting(id);
  scrollRail.cells();
};
$('sheet').addEventListener('focusin', () => scrollRail.selection());
const railAway = () => scrollRail.mode(Boolean(document.body.dataset.view));
new MutationObserver(railAway).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
railAway();

// A cell that could not import a module (ENVIRONMENT.md). A package uv
// already has on this Mac goes into the document's environment at once,
// with no question: using what is downloaded needs no permission. Only a
// download asks (Taylor, 2026-09-27). Either way the header gains the
// pin and the cell runs again in the same session. Only with an engine —
// Pyodide downloads from the web on import.
const MISSING = /ModuleNotFoundError: No module named '([A-Za-z_][A-Za-z0-9_]*)/;
// Modules already added without asking: if one still will not import
// (its package is named differently), ask rather than loop.
const addedQuietly = new Set<string>();
// Every completed run is a point on the project's autosave record
// (docs/AUTOSAVE.md): the shell commits `knuth: cell run [n]` if anything
// in the project changed. Told once the run's writes have landed — the
// document (noteChange's autosave, 1.2 s) and the project contract
// (syncArtifacts' persist, 300 ms) — so the commit holds what the run
// produced; runs completing while those settle (a run-all) are reported
// together, `cell run [1, 2, 3]`, and `cell run [3] (error)` when one of
// them raised, which the history view rings in red. Nothing in a browser
// tab.
const ranCells: number[] = [];
let ranRaised = false;
let runReport: Promise<void> | null = null;
docView.onRunDone = (cell, ok) => {
  activeCellRuns--;
  scrollRail.cells();
  if (!shell) return;
  ranCells.push(cell);
  if (!ok) ranRaised = true;
  if (runReport) return;
  runReport = (async () => {
    try {
      await Promise.all([fileManager.settled(), artifactsSettled]);
    } finally {
      runReport = null;
      const raised = ranRaised;
      ranRaised = false;
      const cells = ranCells.splice(0);
      if (!tracking.enabled) reportCellRun(shell, cells, raised);
    }
  })();
};
docView.onRunFailed = (traceback, rerun, working) => {
  const install = kernel.install?.bind(kernel);
  const module = MISSING.exec(traceback)?.[1];
  if (!install || !module) return;
  const cell = { rerun, working };
  if (addedQuietly.has(module)) {
    offerDownload(module, install, cell);
    return;
  }
  addedQuietly.add(module);
  void (async () => {
    // The cell's own spinner says uv is at work on it; nothing else does.
    working(true);
    const result = await install(module, serializeDocument(docView.doc));
    if (result?.ok) {
      await afterInstall(result, cell);
    } else if (result?.download) {
      offerDownload(module, install, cell);
    } else {
      working(false);
      toast(`Could not add ${module}: ${result?.error ?? 'the engine is not connected'}`);
    }
  })();
};

type Install = (
  module: string,
  text?: string,
  download?: boolean,
) => Promise<{ ok: boolean; restart?: boolean; error?: string; download?: boolean } | null>;

/** The cell a missing import came from: run it again, or show uv working. */
interface FailedCell {
  rerun: () => Promise<boolean>;
  working: (on: boolean) => void;
}

function offerDownload(module: string, install: Install, cell: FailedCell) {
  // Waiting on the person, not on uv: no spinner until they say yes.
  cell.working(false);
  toast(
    `${module} isn't on this Mac`,
    { label: 'Download with uv', run: () => void downloadAndRerun(module, install, cell) },
    { stay: true },
  );
}

async function downloadAndRerun(module: string, install: Install, cell: FailedCell) {
  // Up at once and until it is done: the engine's events take it over.
  progress(`Downloading ${module}…`);
  cell.working(true);
  // The page's own text goes along: its header is the one to keep in step
  // with when the session's environment is a scratch one.
  const result = await install(module, serializeDocument(docView.doc), true);
  if (!result?.ok) cell.working(false);
  if (!result) {
    toast(`Could not download ${module}: the engine is not connected`);
    return;
  }
  if (!result.ok) return; // the dependency event already said why
  await afterInstall(result, cell);
}

async function afterInstall(result: { restart?: boolean }, cell: FailedCell) {
  if (result.restart) {
    // Only an engine without environments for every session asks this.
    cell.working(false);
    await kernel.restart(fileManager.root ?? undefined, fileManager.path);
    docView.markAllStale();
    await docView.runStale();
  } else {
    // Same session, same variables: the cell just runs again (and its
    // spinner carries straight on into the run).
    await cell.rerun();
  }
  void session?.refresh();
}

function repaintName() {
  const label = $('file-name');
  // The name's own text is exactly the name (a rename's input replaces it
  // while it is open).
  if (!label.querySelector('input')) label.textContent = fileManager.name;
  // The save mark, Plass's dot: green when the file on disk holds the
  // document, red when it does not — unsaved changes, or no file yet
  // (⌘S then picks where it lives).
  const homeless = !fileManager.path && !fileManager.handle;
  const unsaved = homeless || fileManager.dirty;
  const pod = $('doc-pod');
  pod.classList.toggle('doc-saved', !unsaved);
  pod.classList.toggle('doc-unsaved', unsaved);
  $('doc-mark').title = homeless
    ? fileManager.courseCopy ? 'Not saved yet' : 'Not saved yet — ⌘S picks its folder'
    : fileManager.workbook
      ? 'Read-only — ⌘S saves the sheet as CSV'
      : fileManager.writeBlocked
      ? 'Not being saved — the browser needs your OK, ⌘S asks'
      : unsaved
      ? fileManager.autosave ? 'Unsaved changes' : 'Unsaved changes — autosave is off, ⌘S saves'
      : 'Saved';
  // The folder beside the name, in a sibling so the name's own text stays
  // exactly the name: the path's folder (home as ~), or an attached
  // folder's name, or nothing. It is what gives way when the pill is short,
  // from its start, so the nearest folder stays (styles.css).
  const folder = $('doc-folder');
  const where = fileManager.path ? fileManager.root ?? dirname(fileManager.path) : null;
  folder.firstElementChild!.textContent = where ? tilde(where) : fileManager.dir?.name ?? '';
  folder.title = where ?? '';
  folder.hidden = !folder.textContent;
  // Just the file name: the installed app's window prepends its own
  // app name, so anything more reads twice.
  document.title = fileManager.name;
  // Save, in the pill, only when something needs it: autosave is off, or
  // the document has no file yet (Save… picks where it lives). ⌘S always
  // saves; on a workbook it writes the sheet as a CSV (file-manager.ts,
  // saveSheet), which no button offers.
  const save = $('doc-save') as HTMLButtonElement;
  const download = fileManager.courseCopy && homeless && !fileManager.canPickCopy;
  const saveLabel = download ? 'Download' : homeless ? 'Save…' : 'Save';
  // … or, in a browser tab, the browser has yet to let Knuth write it.
  const blocked = fileManager.writeBlocked;
  save.hidden = !!fileManager.workbook || (fileManager.autosave && !homeless && !blocked);
  if (save.textContent !== saveLabel) save.textContent = saveLabel;
  save.title = download
    ? 'Download the current copy. Changes need a new download.'
    : homeless
    ? 'Save… — pick where it lives (⌘S)'
    : blocked
      ? 'Save (⌘S) — allow Knuth to write this file, then it saves as you type'
      : 'Save (⌘S) — autosave is off for this document';
  reportUnsaved();
}

/** A folder as a person reads it: their home as ~. The page has no way to
 *  ask for the home folder, so a home is what macOS and Linux put there —
 *  /Users/<name> or /home/<name> — but not /Users/Shared, which is no
 *  one's. */
function tilde(path: string): string {
  return path.replace(/^\/(?:Users|home)\/(?!Shared(?:\/|$))[^/]+(?=\/|$)/, '~');
}

// During boot restore, setDoc must NOT restart the kernel — the whole
// point is rejoining the resumed session with its document.
let restoring = true;

/** The document on screen, in the view its name calls for. */
function showDocument(doc: KnuthDocument) {
  // Anything but a .py or a notebook is a plain text file: pin it to
  // the source editor (the cell workbench is for Python cell documents).
  const name = fileManager?.name ?? DEFAULT_DOC_NAME;
  docView.setPlain(!isCellDocument(name), plainGrammarFor(name));
  // A .csv/.tsv opens as a grid of cells, with the source editor a
  // toggle away; a workbook's sheet as a read-only grid, its sheets as
  // tabs (the engine's CSV reading of the sheet on screen).
  const book = fileManager?.workbook;
  docView.setGrid(
    book ? ',' : delimiterFor(name),
    book ? { names: book.sheets, current: book.sheet, pick: (sheet) => void fileManager.showSheet(sheet) } : null,
  );
  docView.setDoc(doc);
}

/** A browser tab's file (file-manager.ts, writeBlocked): the browser asks
 *  before a page may write a file on the person's computer, and only at a
 *  click, so the toast is that click. It stays until answered or replaced;
 *  the pill's Save and ⌘S ask the same (repaintName). Allowed, what is
 *  unsaved is written and autosave goes on as in the app. */
function offerWrite() {
  const name = fileManager.name;
  toast(
    `Allow Knuth to save your changes to ${name}`,
    {
      label: 'Allow',
      run: () =>
        void fileManager.grantWrite().then((ok) => {
          if (!ok) return;
          if (fileManager.courseCopy || fileManager.dir || fileManager.root) {
            toast(fileManager.autosave ? `Saving to ${name} as you type` : `Knuth can save to ${name}`);
            return;
          }
          toast(`Saving to ${name} — attach its folder to read local CSVs`, {
            label: 'Attach folder',
            run: attachProjectFolder,
          });
        }),
    },
    { stay: true },
  );
}

fileManager = new FileManager({
  getDoc: () => docView.doc,
  setDoc: (doc) => {
    showDocument(doc);
    // A different document deserves a fresh session — otherwise the
    // previous document's variables haunt the explorer and values.json.
    // By path, the session also moves to the document's folder and into
    // the document's own environment.
    if (!restoring && kernel.isReady) {
      void kernel
        .restart(fileManager?.root ?? undefined, fileManager?.path ?? null)
        .then(() => void session?.refresh());
    }
  },
  onPathChanged: (path) => {
    // Saved or renamed: the session follows the file without a restart —
    // its variables stay, and relative paths resolve in the new folder.
    kernel.moveTo?.(fileManager.root, path);
  },
  onState: () => { repaintName(); updateHistoryFile(); },
  message: toast,
  getFigures: () => docView.collectFigures(),
  setFigures: (figures) => docView.restoreFigures(figures),
  notebookText,
  notebookJson,
  showDoc: showDocument,
  onSaveBlocked: offerWrite,
  onDiskChange: (doc) => {
    // Same document, fresh from disk (knuth run receipts, an outside
    // editor, a rewind): replace in place and keep the session — restarting
    // on every external save would kill exploration state mid-thought —
    // and the place: the view, the scroll and the focused cell (place.ts).
    const restore = keepPlace($('doc'), $('sheet'));
    const source = docView.isSource;
    showDocument(doc);
    if (source && !docView.isSource) docView.setSource(true);
    if (fileManager.dir || fileManager.root) docView.hydrateAll();
    restore();
  },
  // A header that changed under a running document: only the preamble
  // moves, so the cell that is running keeps its live output.
  setPreamble: (lines) => docView.setPreamble(lines),
  openPath: files.open,
  savePath,
  statPath: files.stat,
  renamePath: files.rename,
  persist: persistContract,
  ...(shell
    ? {
        pickPath: () => askShellPath({ type: 'open' }),
        pickSavePath: (name: string) => askShellPath({ type: 'saveAs', name }),
      }
    : {}),
  onOpened: () => {
    reportFallback();
    if (fileManager.root || fileManager.dir) {
      docView.hydrateAll();
      return;
    }
    // A file the browser will not let the page write yet gets that offer
    // first (offerWrite), and this one once it is allowed.
    if (!fileManager.writeBlocked) {
      toast(`Opened ${fileManager.name} — attach its folder to read local CSVs`, {
        label: 'Attach folder',
        run: attachProjectFolder,
      });
    }
  },
});

const documentReady = (async () => {
  const params = new URLSearchParams(location.search);
  const source = params.get('url');
  if (source !== null && pythonInBrowser && !shell && !openParam) {
    document.body.inert = true;
    progress('Opening notebook…');
    let opened = false;
    try {
      await fileManager.openCourse(await courseFile(source));
      opened = true;
      toastEl.hidden = true;
    } catch (error) {
      if (!(await fileManager.restoreSession())) fileManager.newDoc();
      toast(`Could not open the course notebook. ${error instanceof Error ? error.message : error}`, undefined, { stay: true });
    } finally {
      document.body.inert = false;
      restoring = false;
      // Even after a failed fetch, a reload mustn't replace new edits.
      params.delete('url');
      history.replaceState(null, '', location.pathname + (params.size ? '?' + params : ''));
    }
    if (opened) {
      offerCourseFolder(fileManager.name, fileManager.canPickCopy, () => fileManager.saveCopy(), offerInstall);
    } else if (fileManager.writeBlocked) offerWrite();
    return;
  }
  const restored = await fileManager.restoreSession();
  if (openParam && fileManager.path !== openParam) {
    // Launched with a document: open it as the session's own (the kernel
    // already attached in its folder, so no restart), then drop the
    // parameter so a reload restores rather than reopens. Through the
    // engine the open needs the socket; through the shell it needs nothing.
    // (While uv builds the environment, as long as that takes.)
    for (let waited = 0; !opensViaShell && !kernel.isReady && (waited < 8000 || environmentSyncing); waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const opened = await fileManager.openPath(openParam);
    if (!opened && !restored) fileManager.newDoc();
  } else if (!restored) {
    fileManager.newDoc();
  }
  if (openParam) history.replaceState(null, '', window.location.pathname);
  // The folder handle reconnects after the document renders: resolve
  // figure receipts now that figs/ is reachable.
  if (restored && (fileManager.dir || fileManager.root)) docView.hydrateAll();
  restoring = false;
  updateHistoryFile();
  // A reloaded tab: the browser dropped its OK to write the file.
  if (fileManager.writeBlocked) offerWrite();
})();

// Knuth.app's View › Zoom In / Zoom Out / Actual Size (shell 0.2.11,
// app/knuth.json `zoom: "page"`): the column drawn larger or smaller and
// nothing else (column-zoom.ts); the toast says where it is.
shell?.on('zoom', (detail) => {
  const step = (detail as { step?: unknown } | null)?.step;
  if (step === 1 || step === -1 || step === 0) toast(`Zoom ${Math.round(zoomColumn(step, $('doc')) * 100)}%`);
});

// A rewind in the shell's history view (shell.ts, answerRewinds): asked
// to save, the document is written through ⌘S's write (ok: false, with
// why, refuses the rewind: a document with no file, a write that failed)
// and the autosave holds until the rewind is over, so it cannot write back
// over the file being restored; told to reload a path that is this document's,
// it is re-read through the shell and replaced in place. The session is
// not rewound: its names stay, and every cell is stale.
if (shell) {
  answerRewinds(shell, {
    path: () => fileManager.path,
    save: async () => {
      if (tracking.enabled && activeCellRuns) return 'A cell is running. Try restoring after it finishes.';
      // Acquire the existing hold immediately. A timeout or a refusal in
      // another window can release it while these output writes are landing.
      const error = await fileManager.saveForRewind();
      if (tracking.enabled && !error) {
        let writing;
        do {
          writing = artifactsSettled;
          await writing;
        } while (writing !== artifactsSettled);
      }
      return error;
    },
    // The close dialog's Save: a write that failed falls back to the save
    // panel, and says so itself (saveForClose, saveAs).
    saveForClose: (choose) => fileManager.saveForClose(choose),
    release: () => fileManager.release(),
    reload: async (rewound) => {
      const error = await fileManager.reloadFromDisk();
      docView.markAllStale();
      toast(error ? `${rewound}, but ${fileManager.name} could not be read: ${error}` : `${rewound}; the session is as it was, so every cell is stale`);
    },
  });
}

$('view-toggle').addEventListener('click', () => docView.setSource(!docView.isSource));
$('add-code').addEventListener('click', () => docView.insertRelative('program'));
$('add-scratch').addEventListener('click', () => docView.insertRelative('scratch'));
$('add-text').addEventListener('click', () => docView.insertRelative('text'));
$('run-all').addEventListener('click', () => void docView.runAllProgram());
$('run-stale').addEventListener('click', () => void docView.runStale());
$('stop').addEventListener('click', () => kernel.interrupt());
$('clear-outputs').addEventListener('click', () => docView.clearOutputs());

// A right click on a code cell: its output, or every cell's, cleared (the
// rail's tile and Esc then O do the same). The shell gives the page no
// menu of its own, so nothing is lost over the code.
const cellMenu = menu.context('Cell');
let menuCell: string | null = null;
const clearOne = menu.item(cellMenu, 'Clear output', () => menuCell && docView.clearOutputOf(menuCell), {
  title: 'Clear this cell’s output (Esc then O)',
});
const clearAll = menu.item(cellMenu, 'Clear all outputs', () => docView.clearOutputs(), {
  title: 'Clear every cell’s output',
});
$('sheet').addEventListener('contextmenu', (e) => {
  const at = docView.codeCellAt(e.target as Node);
  if (!at) return;
  e.preventDefault();
  menuCell = at.id;
  clearOne.disabled = !at.hasOutput;
  clearAll.disabled = !docView.hasOutputs;
  menu.openAt(cellMenu, e.clientX, e.clientY);
});
$('restart').addEventListener('click', () => {
  void kernel.restart().then(() => {
    docView.markAllStale();
    session?.restarted();
    toast('Fresh session');
  });
});

window.addEventListener(
  'keydown',
  (e) => {
    if (document.body.inert || $('course-folder') || !(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      saveDocument();
    } else if (key === 'o') {
      e.preventDefault();
      void fileManager.open();
    } else if (key === 'e' && e.shiftKey) {
      // Toggle between the raw source editor and the cell view.
      e.preventDefault();
      docView.setSource(!docView.isSource);
    } else if (
      key === 'z' &&
      !e.shiftKey &&
      pendingRestore &&
      // In the grid ⌘Z is the grid's own undo; from the find bar over
      // it, the Replace All just made.
      (document.body.dataset.view !== 'grid' || !!(e.target as Element).closest?.('#find'))
    ) {
      // The undo the user means: reverse the structural change.
      e.preventDefault();
      e.stopPropagation();
      pendingRestore();
      pendingRestore = null;
    }
  },
  { capture: true },
);

// Click the document slug to rename the file in place.
$('file-name').addEventListener('click', () => {
  const label = $('file-name');
  if (label.querySelector('input')) return;
  const input = document.createElement('input');
  input.className = 'rename';
  input.value = fileManager.name;
  label.textContent = '';
  label.append(input);
  input.focus();
  input.setSelectionRange(0, input.value.replace(/\.(py|ipynb)$/i, '').length);
  let done = false;
  const finish = async (commit: boolean) => {
    if (done) return;
    done = true;
    if (commit) await fileManager.rename(input.value);
    input.remove();
    repaintName(); // the label again, whether renamed or cancelled
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void finish(true);
    else if (e.key === 'Escape') void finish(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => void finish(true));
});

// OS file-handler launches (installed PWA, Finder double-click) arrive
// here. Registered at end of boot, after every object it touches exists.
window.launchQueue?.setConsumer((params) => {
  const file = params.files[0];
  if (file && file.kind === 'file') {
    // The folder offer rides the shared onOpened hook (a launched file
    // handle can't reach its parent; the picker startIn points there).
    const handle = file as FileSystemFileHandle;
    // A queued launch wins even if the previous tab snapshot is still
    // reconnecting its own file and folder in IndexedDB.
    void documentReady.then(() => fileManager.loadHandle(handle)).catch((e) => {
      console.warn('Launched file failed to open', e);
      toast('Could not open the launched file — try again');
    });
  }
});

// The service worker keeps the PWA's shell for a launch with no engine.
// Inside Knuth.app the shell starts the engine and serves the page, so it
// has no job there, and a cached page could only be a stale one.
if ('serviceWorker' in navigator && !shell) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((error) => {
      console.warn('Knuth service worker registration failed', error);
    });
  });
}
