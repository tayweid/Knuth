// Real files: open/save cell documents (.py, and .ipynb notebooks, which
// the page holds as the same percent text) on disk. Two modes (APP.md):
//
// - By PATH: the document has an absolute path and the engine reads,
//   writes, stats and renames it over the socket. This is Knuth.app, and
//   any page opened with ?open=. No browser file handles, no permission
//   prompts, works in every browser.
// - By HANDLE: Plass's FileManager pattern, trimmed — File System Access
//   handles with silent debounced autosave on Chromium; <input type=file>
//   / download fallback elsewhere. The plain-browser-tab path.
//
// `path` being set is the mode switch; everything else follows from it.

import { parseDocument, serializeDocument, type KnuthDocument } from './format/percent.ts';
import type {
  ConvertResult,
  DocumentResult,
  PersistedResult,
  RenamedResult,
  SavedResult,
  StatResult,
  WorkbookSheet,
} from './kernel/kernel.ts';
import { writeContract } from './contract.ts';
import { figurePng } from './safe-svg.ts';
import { findHeader, spliceHeader } from './header.ts';
import { TEXT_EXTENSIONS } from './plain-file.ts';

export interface FileHooks {
  getDoc(): KnuthDocument;
  /** Replace the document on screen (open, new). */
  setDoc(doc: KnuthDocument): void;
  /** Name/dirty changed — update chrome. */
  onState(): void;
  message(text: string): void;
  /** A document was opened from disk (picker, recent, launch). */
  onOpened?(): void;
  /** Autosave needs a write permission it can only get from a gesture
   *  (typical after a Finder launch): offer the user a grant button. */
  onSaveBlocked?(): void;
  /** Displayed figures per cell, for the session stash / its restore. */
  getFigures?(): Array<string[] | null>;
  setFigures?(figures: Array<string[] | null>): void;
  /** A notebook held by a browser file handle: its JSON as the percent
   *  text the page edits, and that text back as JSON merged into `base`
   *  (the file as it is now), both by the engine's one translation
   *  (python/knuth/ipynb.py; null: no Python yet). By path the answerer
   *  of openPath/savePath translates, and these are not called. */
  notebookText?(raw: string): Promise<ConvertResult | null>;
  notebookJson?(text: string, base: string | null): Promise<ConvertResult | null>;
  /** The open file changed on disk under a clean document (an outside
   *  editor, knuth run receipts): here is its fresh parse. */
  onDiskChange?(doc: KnuthDocument): void;
  /** Only the preamble changed (a header the engine grew): update it
   *  without rebuilding the cells, which may be running. */
  setPreamble?(lines: string[]): void;
  /** Documents by path, answered by the engine (null: no engine).
   *  `sheet` names an Excel workbook's sheet. */
  openPath?(path: string, sheet?: string): Promise<DocumentResult | null>;
  savePath?(path: string, text: string, purpose?: 'document'): Promise<SavedResult | null>;
  statPath?(path: string): Promise<StatResult | null>;
  renamePath?(path: string, name: string): Promise<RenamedResult | null>;
  persist?(): Promise<PersistedResult | null>;
  /** Native dialogs from the shell: an absolute path, or null if cancelled.
   *  Present means the page runs inside Knuth.app. */
  pickPath?(): Promise<string | null>;
  pickSavePath?(name: string): Promise<string | null>;
  /** The document's path changed without a new document arriving (save
   *  as, rename): the session's environment is per document, so the
   *  caller restarts the kernel for the new path. */
  onPathChanged?(path: string | null): void;
  /** Show the document again as its name and `workbook` now say — a
   *  workbook's other sheet, a sheet saved as a CSV — in the same
   *  session. */
  showDoc?(doc: KnuthDocument): void;
}

/** An Excel workbook, by its name: opened by the engine alone, one sheet
 *  at a time, and never written (python/knuth/workbook.py). */
export function isWorkbook(name: string): boolean {
  return /\.xls[xm]$/i.test(name);
}

/** A Jupyter notebook, by its name: a cell document like a .py, held as
 *  percent text and written back into its own JSON. */
export function isNotebook(name: string): boolean {
  return /\.ipynb$/i.test(name);
}

/** The cell workbench's documents; every other name is a plain file. */
export function isCellDocument(name: string): boolean {
  return /\.py$/i.test(name) || isNotebook(name);
}

/** Which view a name opens in: the cells, or a plain file of its
 *  extension (the grid for .csv/.tsv, a grammar for the rest). */
function viewOf(name: string): string {
  return isCellDocument(name) ? 'cells' : (name.match(/\.[^./]+$/)?.[0].toLowerCase() ?? '');
}

/** The folder part of an absolute path, either separator. */
export function dirname(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut <= 0 ? path.slice(0, 1) : path.slice(0, cut);
}

export function basename(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return path.slice(cut + 1);
}

const RECENT_PATHS = 'knuth-recent-paths';
export interface RecentPath {
  name: string;
  path: string;
  time: number;
}

function readRecentPaths(): RecentPath[] {
  try {
    const raw = localStorage.getItem(RECENT_PATHS);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return [];
    return list.filter(
      (e): e is RecentPath =>
        !!e && typeof e === 'object' &&
        typeof (e as RecentPath).name === 'string' &&
        typeof (e as RecentPath).path === 'string' &&
        typeof (e as RecentPath).time === 'number',
    );
  } catch {
    return [];
  }
}

// Any text file opens: .py and .ipynb as cell documents, and
// everything else in the plain source editor (plain-file.ts names them).
// One picker type carries them all — separate filter entries would hide
// .py files exactly when someone is looking for either.
const PY_TYPE: FilePickerType[] = [
  {
    description: 'Python cell documents and text files',
    accept: {
      'text/x-python': ['.py'],
      'application/x-ipynb+json': ['.ipynb'],
      'text/plain': TEXT_EXTENSIONS,
    },
  },
];

const NEW_DOC = '# %%\n';

/** The documents whose autosave is off, by path (setAutosave). Off is
 *  the exception, so only those are kept. */
const AUTOSAVE_OFF = 'knuth-autosave-off';

function readAutosaveOff(): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(AUTOSAVE_OFF) ?? '[]') as unknown;
    return new Set(Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeAutosaveOff(off: Set<string>) {
  try {
    if (off.size === 0) localStorage.removeItem(AUTOSAVE_OFF);
    else localStorage.setItem(AUTOSAVE_OFF, JSON.stringify([...off]));
  } catch (e) {
    console.warn('Could not persist the autosave setting', e);
  }
}

/** The longest a rewind holds the autosave when its reload never comes
 *  (refused after the save, or a shell that stopped): the record's own
 *  commits before and after the write take seconds on a large project. */
const HOLD_MS = 30_000;

/** Nothing written in it: no line but blank ones, before the cells, in
 *  them or in their outputs (a new document, or one emptied again). */
export function isBlankDocument(doc: KnuthDocument): boolean {
  const blank = (lines: readonly string[]) => lines.every((line) => !line.trim());
  return blank(doc.preamble) && doc.cells.every((cell) => blank(cell.source) && blank(cell.output));
}

/** The default document name. It is what the browser tab shows, so it says
 *  which app the tab is rather than that the file is nameless. */
export const DEFAULT_DOC_NAME = 'Knuth.py';
export interface RecentEntry {
  name: string;
  time: number;
  copyId?: string;
  folder?: FileSystemDirectoryHandle;
  /** Handle mode. */
  handle?: FileSystemFileHandle;
  /** Path mode. */
  path?: string;
}

// Minimal IndexedDB kv store: file handles are structured-cloneable, so
// recents survive across sessions (permission is re-asked on open).
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('knuth-files', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction('kv').objectStore('kv').get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

interface CourseCopy { raw?: string; copyId?: string }

export class FileManager {
  // A course handout has no connection to any local file until Save.
  // Keep the notebook JSON for metadata and outputs on that first write.
  private course: CourseCopy | null = null;
  private choosingCopy = false;
  get courseCopy(): boolean { return this.course !== null; }
  get canPickCopy(): boolean { return typeof window.showDirectoryPicker === 'function'; }

  handle: FileSystemFileHandle | null = null;
  /** Project folder: where the contract (values.json, figs/) lands. */
  dir: FileSystemDirectoryHandle | null = null;
  /** Path mode: the document's absolute path, and the folder the session's
   *  kernel runs in (the path's folder; kept for a homeless new doc). */
  path: string | null = null;
  root: string | null = null;
  name = DEFAULT_DOC_NAME;
  dirty = false;
  /** An Excel workbook's sheet is on screen: the text is the engine's
   *  reading of that sheet as CSV, under the workbook's own path. It is
   *  never dirty and never written; ⌘S writes the sheet as a CSV
   *  elsewhere, which then becomes the document (saveSheet). */
  workbook: WorkbookSheet | null = null;
  /** Whether edits reach the disk by themselves (scheduleFlush, 1.2 s
   *  after each, and when the window is hidden). Off, only ⌘S, a close
   *  and a rewind's save write, and the document stays dirty meanwhile:
   *  for a file something else watches and reloads on every write
   *  (Taylor, 2026-10-11: ManimLive's viewer under a manim scene, "so it
   *  gets kind of annoying"). Per document, remembered by its path
   *  (setAutosave); a document with no file keeps the window's choice
   *  and carries it to the file ⌘S gives it. */
  autosave = true;
  /** Handle mode: the browser has not (or no longer) let the page write
   *  the document's file. A picked or launched file arrives readable only,
   *  and a grant lapses when the tab reloads or the browser restarts; the
   *  browser asks only during a click or a key press, so nothing is
   *  written until the person allows it (onSaveBlocked's toast, the pill's
   *  Save, ⌘S: grantWrite). The document stays dirty meanwhile. */
  writeBlocked = false;
  readonly supportsFS = typeof window.showOpenFilePicker === 'function';
  private saveTimer = 0;
  /** The autosave under way, so a second call joins it and `settled`
   *  can wait for it. */
  private flushing: Promise<void> | null = null;
  private stashTimer = 0;
  /** Bumped on every edit: a save is clean only if none arrived while it
   *  was in flight, whatever the engine did to the text meanwhile. */
  private changes = 0;
  /** lastModified of the disk version this document reflects (read or
   *  written by us) — the watcher's baseline for "someone else wrote". */
  private diskModified = 0;
  /** A rewind in the shell's history view is under way (`saveForRewind`
   *  until `reloadFromDisk` or `release`, at most HOLD_MS): edits still
   *  mark the document dirty, but nothing writes it, so the autosave
   *  cannot put back the file the rewind is restoring, and the change
   *  poll waits for the rewind's own reload. */
  private held = false;
  private heldTimer = 0;

  constructor(private hooks: FileHooks) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.autosave) void this.flush();
      // Coming back from the outside editor is exactly when a disk
      // change is most likely — don't make the return wait for a tick.
      else void this.pollDisk();
    });
    window.setInterval(() => void this.pollDisk(), 1500);
  }

  /** External edits, hot-reloaded. The File System Access API has no
   *  stable change events, so the handle is polled: lastModified is a
   *  cheap metadata read, and our own writes advance diskModified in
   *  write() so a poll only ever fires for a writer that is not us. A
   *  dirty document never reloads — its autosave is about to overwrite
   *  disk anyway (last writer wins, the same rule two autosaving windows
   *  already live by). */
  private async pollDisk() {
    if (this.dirty || this.held) return;
    if (this.path) {
      await this.pollPath();
      return;
    }
    if (!this.handle) return;
    let file: File;
    try {
      file = await this.handle.getFile();
    } catch {
      return; // moved, deleted, or permission lapsed — surfaces on save
    }
    if (file.lastModified === this.diskModified) return;
    this.diskModified = file.lastModified;
    let text: string;
    try {
      text = await this.readText(file);
    } catch {
      return; // a notebook mid-write elsewhere: the next change is read
    }
    if (text === serializeDocument(this.hooks.getDoc())) return;
    this.hooks.onDiskChange?.(parseDocument(text));
    this.hooks.message(`${this.name} changed on disk — reloaded`);
    this.stash();
  }

  /** Path mode's change poll: a cheap stat by path, then a re-read only
   *  when the mtime moved past what we last read or wrote. */
  private polling = false;

  private async pollPath() {
    if (!this.path || !this.hooks.statPath) return;
    // One question at a time: while the engine is busy (a restart waiting
    // on uv), unanswered checks must not pile up behind each other.
    if (this.polling) return;
    this.polling = true;
    try {
      await this.pollPathOnce();
    } finally {
      this.polling = false;
    }
  }

  private async pollPathOnce() {
    if (!this.path || !this.hooks.statPath) return;
    const stat = await this.hooks.statPath(this.path);
    if (!stat || stat.error || stat.modified == null) return; // gone, or no engine
    if (stat.modified === this.diskModified) return;
    const fresh = await this.hooks.openPath?.(this.path, this.workbook?.sheet);
    if (!fresh || fresh.error || typeof fresh.text !== 'string') return;
    if (this.dirty || this.held) return; // typed meanwhile: the autosave wins; a rewind: its reload
    this.diskModified = fresh.modified ?? stat.modified;
    if (this.workbook && fresh.workbook) this.workbook = fresh.workbook;
    if (fresh.text === serializeDocument(this.hooks.getDoc())) return;
    this.hooks.onDiskChange?.(parseDocument(fresh.text));
    this.hooks.message(`${this.name} changed on disk — reloaded`);
    this.stash();
  }

  /** Whether this page runs inside Knuth.app (native dialogs available). */
  get inShell(): boolean {
    return typeof this.hooks.pickPath === 'function';
  }

  /** Call on every document change: marks dirty, schedules a disk autosave
   *  and a session stash (so reload restores the document alongside the
   *  resumed kernel session). */
  noteChange() {
    // Nothing on a workbook's sheet is an edit (the grid is read-only):
    // a workbook is never dirty, so never written.
    if (this.workbook) return;
    this.changes += 1;
    if (!this.dirty) {
      this.dirty = true;
      this.hooks.onState();
    }
    this.scheduleFlush();
    clearTimeout(this.stashTimer);
    this.stashTimer = window.setTimeout(() => this.stash(), 400);
  }

  private scheduleFlush() {
    if ((!this.handle && !this.path) || this.held || !this.autosave) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = 0;
      void this.flush();
    }, 1200);
  }

  /** The Recent menu's Autosave (main.ts). Turned back on, what is unsaved is written
   *  now. The choice is kept for the document's path, so the file stays
   *  the way it was set the next time it opens; off for a document with
   *  no file is the window's until ⌘S gives it one (saveAs). */
  setAutosave(on: boolean) {
    if (this.autosave === on) return;
    this.autosave = on;
    if (this.path) this.rememberAutosave(this.path);
    if (on && this.dirty) void this.flush();
    this.hooks.onState();
  }

  /** The stored choice for `path` into `autosave` (a document opened or
   *  restored there). */
  private readAutosave(path: string | null) {
    this.autosave = !path || !readAutosaveOff().has(path);
  }

  /** The current choice stored for `path`, moved from `from` on a rename. */
  private rememberAutosave(path: string, from?: string) {
    const off = readAutosaveOff();
    if (from) off.delete(from);
    if (this.autosave) off.delete(path);
    else off.add(path);
    writeAutosaveOff(off);
  }

  get rewinding(): boolean {
    return this.held;
  }

  /** A rewind's `save` (the shell's history view; main.ts): the document
   *  written now through ⌘S's write, and the autosave held until the
   *  rewind's reload. Null once the disk holds the document, at once when
   *  nothing was unsaved; else why not, which refuses the rewind. Never
   *  asks where: a document with no file says so. */
  async saveForRewind(): Promise<string | null> {
    if (!this.path) return `${this.name} is not saved to a file yet`;
    this.held = true;
    clearTimeout(this.heldTimer);
    this.heldTimer = window.setTimeout(() => this.release(), HOLD_MS);
    clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    if (this.flushing) await this.flushing;
    if (!this.dirty) return null;
    return this.flushPath();
  }

  /** What closing the window now would lose (the shell's close guard and a
   *  tab's "Leave site?"; shell.ts, unsavedReporter): unsaved while an edit
   *  is not on disk, except in a document with no file and nothing written
   *  in it, which closes without asking. Save writes quietly when the
   *  document has a file and asks where when it has none — or when its
   *  file could not be written the last time (its folder moved or deleted,
   *  a full or read-only disk), so the close dialog's Save can put it
   *  somewhere else. Knuth never offers `none`: it does not hold a file
   *  changed outside it while the document is dirty — its autosave writes
   *  over it (pollDisk, last writer wins), and a close's write is that
   *  same write. */
  closeState(): { unsaved: boolean; save: 'quiet' | 'choose'; detail?: string } {
    const homeless = !this.path && !this.handle;
    const unsaved = this.dirty && !(homeless && isBlankDocument(this.hooks.getDoc()));
    const failed = this.path && this.writeFailure?.path === this.path ? this.writeFailure.error : null;
    if (failed && unsaved) {
      return {
        unsaved,
        save: 'choose',
        detail: `The last save failed (${failed}). Save… tries again, then asks where to keep your changes.`,
      };
    }
    return { unsaved, save: homeless ? 'choose' : 'quiet' };
  }

  /** The shell's close (⌘W, the close button, quit): the document written
   *  now, so the window can go. Null once the disk holds it (at once when
   *  nothing is unsaved), else why not, and the window stays. `choose` is
   *  the close dialog's Save: a document with no file, or whose file could
   *  not be written, asks where through the shell's save panel (⌘S's save
   *  as). Without it, such a document says why not, and the shell asks the
   *  person. Nothing is held, unlike a rewind's save: the window is going,
   *  or its person stayed to type — and then, if it was not written, the
   *  autosave goes on as before (an edit typed into the close's round trip
   *  is written again before the answer, never left behind). */
  async saveForClose(choose: boolean): Promise<string | null> {
    clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    if (this.flushing) await this.flushing;
    if (!this.dirty) return null;
    // The rewind's reload replaces whatever was typed since its save; a
    // write now would put back the file it is restoring.
    if (this.held) {
      const error = 'a rewind is restoring it; close again in a moment';
      if (choose) this.hooks.message(`Could not save ${this.name}: ${error}`);
      return error;
    }
    let error = this.path || this.handle ? await this.writeForClose() : `${this.name} is not saved to a file yet`;
    // Asking where is for a document with no file, or one whose file the
    // disk refused — not for a missing engine, which no other place fixes.
    let asked = false;
    if (error !== null && choose && !this.handle) {
      const homeless = !this.path;
      if (this.hooks.pickSavePath && (homeless || this.writeFailure?.path === this.path)) {
        asked = true;
        const path = await this.hooks.pickSavePath(this.name);
        const saved = !!path && (await this.saveAs(path));
        error = !saved ? `${this.name} was not saved` : this.dirty ? await this.writeForClose() : null;
      } else if (homeless) {
        asked = true;
        await this.save();
        error = (this.path || this.handle) && !this.dirty ? null : `${this.name} was not saved`;
      }
    }
    if (error !== null) {
      // The window stays: the dialog's Save says why here, unless the
      // person was asked where (a Cancel needs no word; a failed write
      // after it has said so, saveAs). A close that did not happen leaves
      // the document dirty and autosaving (the next change would re-arm
      // it; a cancelled close may have none).
      if (choose && !asked) this.hooks.message(`Could not save ${this.name}: ${error}`);
      this.scheduleFlush();
    }
    return error;
  }

  /** The close's write to the document's own file: written again while an
   *  edit typed during the round trip keeps it dirty, a few times, then
   *  why not. Null once the disk holds what is on screen. */
  private async writeForClose(): Promise<string | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const error = this.path ? await this.flushPath() : await this.writeHandle();
      if (error !== null) return error;
      if (!this.dirty) return null;
    }
    return `${this.name} kept changing while it was saved`;
  }

  /** Handle mode's write, clean only if no edit arrived meanwhile. */
  private async writeHandle(): Promise<string | null> {
    if (!this.handle) return 'it has no file';
    const before = this.changes;
    try {
      await this.write(this.handle);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    if (this.changes === before) {
      this.dirty = false;
      this.hooks.onState();
    }
    return null;
  }

  /** The rewind is over: edits made meanwhile are written as usual. */
  release() {
    if (!this.held) return;
    this.held = false;
    clearTimeout(this.heldTimer);
    if (this.dirty) this.scheduleFlush();
  }

  /** A rewind's reload: the document re-read from disk and replaced in
   *  place (onDiskChange), whatever was typed since its save — the rewind
   *  restored this file, and the record keeps what it replaced ("rewind
   *  from"). Null once it is in, else why not. */
  async reloadFromDisk(): Promise<string | null> {
    if (!this.path || !this.hooks.openPath) {
      this.release();
      return 'it has no file';
    }
    if (this.flushing) await this.flushing;
    const fresh = await this.hooks.openPath(this.path, this.workbook?.sheet);
    if (!fresh || fresh.error || typeof fresh.text !== 'string') {
      this.release();
      return fresh?.error ?? 'the engine is not running';
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    this.diskModified = fresh.modified ?? 0;
    if (this.workbook && fresh.workbook) this.workbook = fresh.workbook;
    this.dirty = false;
    this.release();
    if (fresh.text !== serializeDocument(this.hooks.getDoc())) this.hooks.onDiskChange?.(parseDocument(fresh.text));
    this.hooks.onState();
    this.stash();
    return null;
  }

  /** Resolves once the disk holds the document: a scheduled autosave has
   *  run and no write is in flight. For whoever acts on the saved file —
   *  the shell's autosave record is told of a cell's run only after this,
   *  so its commit holds what the run produced (main.ts). Bounded: a
   *  write that cannot land (no permission yet) is not waited on forever. */
  async settled(): Promise<void> {
    for (let i = 0; i < 60 && (this.saveTimer || this.flushing); i++) {
      if (this.flushing) await this.flushing;
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** Snapshot to sessionStorage: same lifetime as the kernel session —
   *  survives reloads of this tab, never shared with a new window.
   *  Displayed figures ride along under a size budget (SVGs are chunky;
   *  the document text always wins). */
  private stash() {
    const base = {
      name: this.name,
      dirty: this.dirty,
      text: serializeDocument(this.hooks.getDoc()),
      path: this.path,
      root: this.root,
      modified: this.diskModified,
      workbook: this.workbook,
      course: this.course,
    };
    let figures = this.hooks.getFigures?.();
    if (figures) {
      let budget = 3_000_000;
      figures = figures.map((svgs) => {
        if (!svgs) return null;
        const size = svgs.reduce((n, s) => n + s.length, 0);
        if (size > budget) return null;
        budget -= size;
        return svgs;
      });
    }
    try {
      sessionStorage.setItem('knuth-doc', JSON.stringify({ ...base, figures }));
    } catch {
      try {
        // Quota: drop the figures, never the document.
        // Keep the student's edits ahead of large original notebook outputs.
        sessionStorage.setItem('knuth-doc', JSON.stringify({
          ...base, course: this.course && { ...this.course, raw: undefined },
        }));
      } catch (e) {
        console.warn('Session stash failed', e);
      }
    }
  }

  /** Boot-time restore of the reloaded tab's document; reconnects the
   *  file/folder handles silently when the browser still grants them. */
  async restoreSession(): Promise<boolean> {
    const raw = sessionStorage.getItem('knuth-doc');
    if (!raw) return false;
    try {
      const snap = JSON.parse(raw) as {
        name: string;
        dirty: boolean;
        text: string;
        figures?: Array<string[] | null>;
        path?: string | null;
        root?: string | null;
        modified?: number;
        workbook?: WorkbookSheet | null;
        course?: CourseCopy | null;
      };
      // Name first: setDoc reads it to decide plain-file mode (and the
      // workbook, whether the grid is read-only).
      this.name = snap.name;
      this.course = snap.course ?? null;
      this.path = typeof snap.path === 'string' ? snap.path : null;
      this.root = typeof snap.root === 'string' ? snap.root : null;
      this.workbook = this.path && snap.workbook && Array.isArray(snap.workbook.sheets) ? snap.workbook : null;
      this.readAutosave(this.path);
      this.diskModified = typeof snap.modified === 'number' ? snap.modified : 0;
      this.hooks.setDoc(parseDocument(snap.text));
      this.dirty = snap.dirty;
      if (snap.figures) this.hooks.setFigures?.(snap.figures);
    } catch (e) {
      console.warn('Session restore failed', e);
      return false;
    }
    if (this.path) {
      // By path there is nothing to reconnect: the engine has the file.
      this.hooks.onState();
      return true;
    }
    try {
      // The document on screen is this file's latest state, so the handle
      // is its file again at once; writing waits for the person's OK when
      // the browser dropped the grant with the reload.
      if (this.course) {
        // Never infer ownership by filename. Many students will have
        // multiple copies of the same handout, often in different tabs.
        const id = this.course.copyId;
        if (id) {
          const entries = await idbGet<RecentEntry[]>('recents');
          const entry = entries?.find((item) => item.copyId === id);
          this.handle = entry?.handle ?? null;
          if (this.handle) {
            this.dir = entry?.folder ?? null;
            this.writeBlocked = !(await this.canWrite(this.dir ?? this.handle, false));
          } else {
            this.hooks.message('Use Save to reconnect your local copy.');
          }
        }
        this.hooks.onState();
        return true;
      }
      const last = await idbGet<FileSystemFileHandle>('last');
      if (last && last.name === this.name) {
        this.handle = last;
        this.writeBlocked = !(await this.canWrite(last, false));
      }
      // Never make a prior project's datasets visible in another notebook.
      if (this.handle) this.dir = await this.folderContaining(this.handle);
    } catch (e) {
      console.warn('Handle reconnect failed', e);
    }
    this.hooks.onState();
    return true;
  }

  /** Whether the browser lets the page write `handle`. `ask` shows the
   *  browser's own prompt, which it does only during a click or a key
   *  press (and for a moment after a picker closes); outside one the ask
   *  fails, and the answer is no. */
  private async canWrite(handle: FileSystemHandle, ask: boolean): Promise<boolean> {
    try {
      const state = (await handle.queryPermission?.({ mode: 'readwrite' })) ?? 'granted';
      if (state === 'granted') return true;
      if (!ask) return false;
      return (await handle.requestPermission?.({ mode: 'readwrite' })) === 'granted';
    } catch {
      return false;
    }
  }

  private writeBlockedNotified = false;

  /** The file cannot be written until the person allows it: said once per
   *  refusal (the toast's Allow), and the pill keeps a Save meanwhile. */
  private block() {
    const was = this.writeBlocked;
    this.writeBlocked = true;
    if (!was) this.hooks.onState();
    if (!this.writeBlockedNotified) {
      this.writeBlockedNotified = true;
      this.hooks.onSaveBlocked?.();
    }
  }

  /** The document to disk, once: a call during a write joins that write.
   *  Nothing while a rewind holds the autosave. */
  private flush(): Promise<void> {
    if (this.held) return Promise.resolve();
    if (!this.flushing) {
      this.flushing = this.flushNow().finally(() => {
        this.flushing = null;
      });
    }
    return this.flushing;
  }

  private async flushNow() {
    if (!this.dirty) return;
    if (this.path) {
      await this.flushPath();
      return;
    }
    if (!this.handle) return;
    // Asked first, never found out by writing: a write without the grant
    // would raise the browser's prompt under the person's typing (a key
    // press counts as the gesture), where the next Enter answers it.
    const handle = this.handle;
    const allowed = await this.canWrite(this.course && this.dir ? this.dir : handle, false);
    if (handle !== this.handle) return;
    if (!allowed) {
      this.block();
      return;
    }
    const before = this.changes;
    try {
      await this.write(handle);
      if (handle !== this.handle) return;
      // Only what was written is clean (as flushPath).
      if (this.changes === before) this.dirty = false;
      else this.scheduleFlush();
      this.writeBlocked = false;
      this.writeBlockedNotified = false;
      this.hooks.onState();
      if (this.course) this.stash();
    } catch (e) {
      if (handle !== this.handle) return;
      // The grant went between the question and the write.
      if ((e as DOMException)?.name === 'NotAllowedError') {
        this.block();
      } else {
        console.warn('Autosave failed', e);
        if (this.course) {
          this.writeBlocked = true;
          this.hooks.onState();
          this.hooks.message(`Could not autosave ${this.name}. Use Save to try again.`);
        }
      }
    }
  }

  private saveFailedNotified = false;
  /** The last write to the document's path failed, and why: until a write
   *  there succeeds, the close dialog's Save asks where (closeState). Kept
   *  with its path, so a document opened or saved elsewhere since is not
   *  taken for it. A missing engine is not a failed write. */
  private writeFailure: { path: string; error: string } | null = null;

  /** Null once the disk holds what was on screen when it began, else why
   *  not (a rewind's save answers with it). */
  private async flushPath(): Promise<string | null> {
    const path = this.path;
    if (!path || !this.hooks.savePath) return 'it has no file';
    const text = serializeDocument(this.hooks.getDoc());
    const before = this.changes;
    const saved = await this.hooks.savePath(path, text, 'document');
    if (!saved) return 'the engine is not running'; // the next change retries
    if (saved.error) {
      if (!this.saveFailedNotified) {
        this.saveFailedNotified = true;
        this.hooks.message(`Could not save: ${saved.error}`);
      }
      const told = this.writeFailure?.path === path && this.writeFailure.error === saved.error;
      this.writeFailure = { path, error: saved.error };
      if (!told) this.hooks.onState();
      return saved.error;
    }
    this.saveFailedNotified = false;
    const failed = this.writeFailure !== null;
    this.writeFailure = null;
    if (typeof saved.modified === 'number') this.diskModified = saved.modified;
    // A new file gets its header from the engine: what is on disk is the
    // text plus that block, so the page adopts it rather than writing the
    // headerless version back.
    if (saved.header) this.spliceHeader(saved.header, saved.modified);
    // Only what was written is clean: a keystroke during the round trip
    // stays dirty and reschedules.
    if (this.changes === before) {
      this.dirty = false;
      this.hooks.onState();
    } else if (failed) {
      this.hooks.onState();
    }
    return null;
  }

  /** The engine rewrote the document's PEP 723 header on disk (a package
   *  installed for a cell, a header given to a new file): splice the new
   *  block into the text on screen, keeping any unsaved edit, and treat
   *  the write as our own so the change poll does not reload over it. */
  /** `edit`: the header came from somewhere other than this file on disk
   *  (the session's scratch environment), so the text must carry it to
   *  disk — an edit like any other, autosaved. Otherwise the engine wrote
   *  the file itself and `modified` is its new mtime. */
  spliceHeader(lines: string[], modified?: number, edit = false) {
    const doc = this.hooks.getDoc();
    const preamble = spliceHeader(doc.preamble, lines);
    if (!edit && typeof modified === 'number') this.diskModified = modified;
    if (preamble.join('\n') === doc.preamble.join('\n')) return;
    if (this.hooks.setPreamble) this.hooks.setPreamble(preamble);
    else this.hooks.onDiskChange?.({ ...doc, preamble });
    if (edit) this.noteChange();
    else this.stash();
  }

  /** Whether the document declares its packages (has a PEP 723 block). */
  get hasHeader(): boolean {
    return findHeader(this.hooks.getDoc().preamble) !== null;
  }

  /** Open a document by absolute path through the engine (APP.md). The
   *  path's folder becomes the session root; the caller restarts the
   *  kernel there through the setDoc hook. */
  async openPath(path: string): Promise<boolean> {
    if (!this.hooks.openPath) return false;
    const reply = await this.hooks.openPath(path);
    if (!reply) {
      this.hooks.message('Opening a document needs the engine — is it running?');
      return false;
    }
    if (reply.error || typeof reply.text !== 'string' || typeof reply.path !== 'string') {
      this.hooks.message(`Could not open ${basename(path)}: ${reply.error ?? 'no document'}`);
      return false;
    }
    this.handle = null;
    this.writeBlocked = false;
    this.dir = null;
    this.root = dirname(reply.path);
    this.name = reply.name ?? basename(reply.path);
    this.workbook = reply.workbook ?? null;
    this.path = reply.path;
    this.readAutosave(this.path);
    this.hooks.setDoc(parseDocument(reply.text));
    this.diskModified = reply.modified ?? 0;
    this.dirty = false;
    this.saveFailedNotified = false;
    this.writeFailure = null;
    this.hooks.onState();
    this.hooks.message(this.workbook ? this.sheetNote(`Opened ${this.name}`) : `Opened ${this.name}`);
    this.addRecentPath(reply.path, this.name);
    this.stash();
    this.hooks.onOpened?.();
    return true;
  }

  /** Give a homeless document a path and write it there. */
  async saveAs(path: string): Promise<boolean> {
    if (!this.hooks.savePath) return false;
    const text = serializeDocument(this.hooks.getDoc());
    const before = this.changes;
    const saved = await this.hooks.savePath(path, text, 'document');
    if (!saved || saved.error) {
      this.hooks.message(`Could not save: ${saved?.error ?? 'the engine is not running'}`);
      return false;
    }
    this.handle = null;
    this.writeBlocked = false;
    this.dir = null;
    this.path = saved.path ?? path;
    this.root = dirname(this.path);
    this.name = basename(this.path);
    this.workbook = null; // what was written is the document now
    if (this.autosave) this.readAutosave(this.path);
    else this.rememberAutosave(this.path);
    this.diskModified = saved.modified ?? 0;
    this.writeFailure = null;
    this.saveFailedNotified = false;
    // Only what was written is clean (as flushPath): an edit during the
    // round trip stays dirty, and the autosave, now that there is a file,
    // writes it.
    this.dirty = this.changes !== before;
    if (saved.header) this.spliceHeader(saved.header, saved.modified);
    if (this.dirty) this.scheduleFlush();
    this.hooks.onState();
    this.hooks.message(`Saved ${this.name}`);
    this.addRecentPath(this.path, this.name);
    this.stash();
    this.hooks.onOpened?.();
    this.hooks.onPathChanged?.(this.path);
    return true;
  }

  /** A workbook's other sheet, read afresh by the engine and shown in the
   *  same session. */
  async showSheet(sheet: string) {
    const path = this.path;
    if (!this.workbook || !path || !this.hooks.openPath) return;
    const reply = await this.hooks.openPath(path, sheet);
    if (this.path !== path || !this.workbook) return; // another document since
    if (!reply || reply.error || typeof reply.text !== 'string' || !reply.workbook) {
      this.hooks.message(`Could not open ${sheet}: ${reply?.error ?? 'the engine is not running'}`);
      return;
    }
    this.workbook = reply.workbook;
    this.diskModified = reply.modified ?? 0;
    this.hooks.showDoc?.(parseDocument(reply.text));
    if (this.workbook.truncated) this.hooks.message(this.sheetNote(this.workbook.sheet));
    this.stash();
  }

  /** What opening a workbook's sheet says: that it is read-only and what
   *  ⌘S does, or that the sheet was cut short. */
  private sheetNote(lead: string): string {
    const book = this.workbook!;
    if (book.truncated) {
      return `${lead} — only its first ${book.rows.toLocaleString()} rows fit; read the rest with pandas.read_excel`;
    }
    return `${lead}, read-only — ⌘S saves ${book.sheets.length > 1 ? 'this sheet' : 'it'} as CSV`;
  }

  /** ⌘S on a workbook: the sheet on screen written as a CSV where the save
   *  panel says (by default beside the workbook, named after it), and that
   *  CSV is the document from then on — a grid with a pen. The workbook is
   *  never written. Without the shell's panel, a download. */
  private async saveSheet() {
    const book = this.workbook!;
    if (book.truncated) {
      this.hooks.message(`${book.sheet} is too large to save from here — in a cell, pandas.read_excel(…).to_csv(…) can`);
      return;
    }
    const stem = this.name.replace(/\.[^.]+$/, '');
    const name = book.sheets.length > 1 ? `${stem} - ${book.sheet}.csv` : `${stem}.csv`;
    if (!this.hooks.pickSavePath) {
      await this.download(name);
      return;
    }
    const path = await this.hooks.pickSavePath(name);
    if (path && (await this.saveAs(path))) this.hooks.showDoc?.(this.hooks.getDoc());
  }

  /** The kernel writes values.json and figs/ into its own folder. */
  async persist(): Promise<void> {
    if (!this.hooks.persist) return;
    const result = await this.hooks.persist();
    if (result?.error) this.hooks.message(`Could not write the project folder: ${result.error}`);
  }

  private addRecentPath(path: string, name: string) {
    const kept: RecentPath[] = [{ name, path, time: Date.now() }];
    for (const entry of readRecentPaths()) {
      if (entry.path === path) continue;
      kept.push(entry);
      if (kept.length >= 8) break;
    }
    try {
      localStorage.setItem(RECENT_PATHS, JSON.stringify(kept));
    } catch (e) {
      console.warn('Could not persist recents', e);
    }
  }

  /** The person's OK to write the document's file, asked of the browser
   *  (its own prompt; call from a click or a key press), and what is
   *  unsaved written at once. False when they said no, and the pill's Save
   *  and ⌘S ask again. */
  async grantWrite(): Promise<boolean> {
    if (!this.handle) return false;
    if (!(await this.canWrite(this.course && this.dir ? this.dir : this.handle, true))) {
      this.writeBlocked = true;
      this.hooks.onState();
      this.hooks.message(`${this.name} is not being saved — Save or ⌘S asks again`);
      return false;
    }
    this.writeBlocked = false;
    this.writeBlockedNotified = false;
    this.hooks.onState();
    await this.flush();
    return !this.writeBlocked;
  }

  /** A file's contents as the document text the page edits: a notebook's
   *  cells as percent text, any other file's own. Throws why not, for a
   *  notebook that cannot be read. */
  private async readText(file: File): Promise<string> {
    const raw = await file.text();
    if (!isNotebook(file.name)) return raw;
    const result = await this.hooks.notebookText?.(raw);
    if (!result) throw new Error('a notebook needs Python, which is not running yet');
    if (typeof result.text !== 'string') throw new Error(result.error ?? 'it is not a notebook');
    return result.text;
  }

  /** The document as a file named `name` holds it: its text, or for a
   *  notebook its JSON, merged into what `base` reads from the file now
   *  (null: none). Throws why not. */
  private async fileText(name: string, base: () => Promise<string | null>): Promise<string> {
    const text = serializeDocument(this.hooks.getDoc());
    if (!isNotebook(name)) return text;
    const result = await this.hooks.notebookJson?.(text, await base());
    if (!result) throw new Error('a notebook needs Python, which is not running yet');
    if (typeof result.text !== 'string') throw new Error(result.error ?? 'the notebook could not be written');
    return result.text;
  }

  private async write(handle: FileSystemFileHandle, original?: string | null) {
    const content = await this.fileText(handle.name, async () =>
      original === undefined ? (await handle.getFile()).text() : original);
    const writable = await handle.createWritable();
    await writable.write(content);
    await writable.close();
    // Our own write is not an external change: move the baseline past it.
    this.diskModified = (await handle.getFile()).lastModified;
  }

  newDoc() {
    this.course = null;
    this.handle = null;
    this.writeBlocked = false;
    this.path = null; // root stays: the session keeps its folder
    this.workbook = null;
    this.name = DEFAULT_DOC_NAME;
    this.dirty = false;
    this.hooks.setDoc(parseDocument(NEW_DOC));
    this.hooks.onState();
    this.stash();
  }

  /** A course link starts a new session without adopting a previous
   *  project's file, its folder, or its metadata. */
  async openCourse(file: File) {
    const text = await this.readText(file);
    this.course = { raw: isNotebook(file.name) ? await file.text() : undefined };
    this.handle = null;
    this.dir = null;
    this.path = this.root = null;
    this.workbook = null;
    this.name = file.name;
    this.dirty = this.writeBlocked = false;
    this.hooks.setDoc(parseDocument(text));
    this.hooks.onState();
    this.stash();
  }

  async open() {
    if (this.hooks.pickPath) {
      const path = await this.hooks.pickPath();
      if (path) await this.openPath(path);
      return;
    }
    if (!this.supportsFS) {
      this.openViaInput();
      return;
    }
    try {
      const [handle] = await window.showOpenFilePicker!({ types: PY_TYPE });
      // The picker's click is still the gesture: ask to write now, in the
      // same breath as opening, rather than at the first edit.
      await this.loadHandle(handle, true);
    } catch (e) {
      if ((e as DOMException)?.name !== 'AbortError') console.warn(e);
    }
  }

  /** Folders the user has already granted, newest first. */
  private async knownFolders(): Promise<FileSystemDirectoryHandle[]> {
    const stored = (await idbGet<FileSystemDirectoryHandle[]>('folders')) ?? [];
    const last = await idbGet<FileSystemDirectoryHandle>('lastDir');
    return last ? [last, ...stored.filter((d) => d !== last)] : stored;
  }

  private async rememberFolder(dir: FileSystemDirectoryHandle) {
    const kept = [dir];
    for (const known of await this.knownFolders()) {
      if (kept.length >= 12) break;
      if (!(await known.isSameEntry?.(dir))) kept.push(known);
    }
    await idbSet('folders', kept).catch(() => undefined);
  }

  /** The already-granted folder this file lives in, if we have one.
   *
   *  A launched file arrives as a bare handle: the browser deliberately
   *  withholds its path, and a page cannot obtain a directory without a user
   *  gesture. But it CAN test whether a file is inside a directory it was
   *  already given — so the second file you open from a folder, and every one
   *  after, needs no asking.
   */
  private async folderContaining(
    handle: FileSystemFileHandle,
  ): Promise<FileSystemDirectoryHandle | null> {
    for (const dir of await this.knownFolders()) {
      try {
        // Silent only: prompting needs a gesture we do not have here.
        const granted = (await dir.queryPermission?.({ mode: 'readwrite' })) ?? 'granted';
        if (granted !== 'granted') continue;
        const candidate = await dir.getFileHandle(handle.name).catch(() => null);
        if (candidate && (await candidate.isSameEntry?.(handle))) return dir;
      } catch {
        continue;
      }
    }
    return null;
  }

  /** `ask`: called from a gesture (the picker), so the browser's prompt
   *  to write the file can show now. Without it (a launched file), or when
   *  the person says no, the file opens all the same and onSaveBlocked
   *  offers the grant. */
  async loadHandle(handle: FileSystemFileHandle, ask = false) {
    // First, while the gesture lasts.
    const writable = await this.canWrite(handle, ask);
    const file = await handle.getFile();
    let text: string;
    try {
      text = await this.readText(file);
    } catch (error) {
      this.hooks.message(`Could not open ${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    // An exercise reopened through Open or Recent is still a course
    // copy. Only an identical file handle can reclaim its folder.
    const recent = await this.addRecent(handle, file.name);
    const folderWritable = !recent?.folder || await this.canWrite(recent.folder, false);
    this.course = recent?.copyId ? { copyId: recent.copyId } : null;
    this.dir = recent?.folder ?? null;
    this.path = null;
    this.name = file.name;
    this.workbook = null;
    this.hooks.setDoc(parseDocument(text));
    this.handle = handle;
    this.diskModified = file.lastModified;
    this.dirty = false;
    this.writeBlocked = !writable || !folderWritable;
    this.writeBlockedNotified = false;
    this.hooks.onState();
    this.hooks.message(`Opened ${file.name}`);
    if (!this.course) void idbSet('last', handle).catch(() => undefined);
    // A file opened from a folder we already hold belongs to that folder.
    // Asking again would be asking a question we know the answer to.
    const home = this.dir ?? await this.folderContaining(handle).catch(() => null);
    if (this.handle !== handle) return;
    if (home) {
      this.dir = home;
      this.hooks.onState();
      void idbSet('lastDir', home).catch(() => undefined);
    }
    this.stash();
    this.hooks.onOpened?.();
    // Last, so its offer is the toast left standing.
    if (this.writeBlocked) this.block();
  }

  // ---------- recents ----------

  async recents(): Promise<RecentEntry[]> {
    const byPath: RecentEntry[] = readRecentPaths();
    let byHandle: RecentEntry[] = [];
    try {
      byHandle = (await idbGet<RecentEntry[]>('recents')) ?? [];
    } catch {
      byHandle = [];
    }
    // The shell has no use for handles it cannot open; a tab can use both.
    const all = this.inShell ? byPath : [...byPath, ...byHandle];
    return all.sort((a, b) => b.time - a.time).slice(0, 8);
  }

  private async addRecent(handle: FileSystemFileHandle, name: string, copyId?: string) {
    try {
      const list = (await idbGet<RecentEntry[]>('recents')) ?? [];
      const recent: RecentEntry = { name, time: Date.now(), handle, copyId, folder: copyId ? this.dir ?? undefined : undefined };
      const kept = [recent];
      for (const entry of list) {
        if (entry.name === name && !entry.copyId) continue;
        if (entry.name === name && entry.handle && await handle.isSameEntry?.(entry.handle)) {
          recent.copyId ??= entry.copyId;
          recent.folder ??= entry.folder;
          continue;
        }
        kept.push(entry);
        if (kept.length >= 8) break;
      }
      await idbSet('recents', kept);
      return recent;
    } catch (e) {
      console.warn('Could not persist recents', e);
    }
  }

  /** Reopen a recent file; stored handles need a permission re-grant
   *  (browsers downgrade them across sessions — the click is our gesture). */
  async openRecent(entry: RecentEntry) {
    if (entry.path) {
      await this.openPath(entry.path);
      return;
    }
    if (!entry.handle) return;
    try {
      if (!(await this.canWrite(entry.folder ?? entry.handle, true))) {
        this.hooks.message(`No permission to reopen ${entry.name}`);
        return;
      }
      await this.loadHandle(entry.handle);
    } catch (e) {
      console.warn('Recent open failed', e);
      this.hooks.message(`Could not reopen ${entry.name} — it may have moved`);
    }
  }

  /** A new visit to an exercise must never overwrite a previous attempt.
   *  Serialize allocation across tabs sharing this origin. */
  private async newCopy(dir: FileSystemDirectoryHandle, name: string) {
    const dot = name.lastIndexOf('.');
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
      try {
        await dir.getFileHandle(candidate);
      } catch (e) {
        if ((e as DOMException).name === 'TypeMismatchError') continue;
        if ((e as DOMException).name !== 'NotFoundError') throw e;
        const file = await dir.getFileHandle(candidate, { create: true });
        if ((await file.getFile()).size === 0) return file;
      }
    }
  }

  /** The opening dialog and Save later both come here. A cancellation
   *  leaves the document untouched and the choice available. */
  async saveCopy(): Promise<boolean> {
    const course = this.course;
    if (!course || this.choosingCopy) return false;
    if (!window.showDirectoryPicker) return this.download();
    this.choosingCopy = true;
    try {
      const dir = await window.showDirectoryPicker({ id: 'knuth-course', mode: 'readwrite' });
      if (this.course !== course) return false;
      const handle = await navigator.locks.request('knuth-course-copy', () => this.newCopy(dir, this.name));
      if (this.course !== course) return false;
      const before = this.changes;
      await this.write(handle, course.raw ?? null);
      if (this.course !== course) return false;
      this.handle = handle;
      this.dir = dir;
      this.name = handle.name;
      this.dirty = this.changes !== before;
      this.writeBlocked = false;
      course.raw = undefined;
      course.copyId = crypto.randomUUID();
      await this.addRecent(handle, handle.name, course.copyId);
      void this.rememberFolder(dir).catch(() => undefined);
      if (this.course !== course) return false;
      this.stash();
      this.hooks.onState();
      if (this.dirty) this.scheduleFlush();
      this.hooks.message(this.autosave ? `Autosaving ${this.name} in ${dir.name}` : `Saved ${this.name} in ${dir.name}`);
      return true;
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return false;
      throw error;
    } finally {
      this.choosingCopy = false;
    }
  }

  async save() {
    if (this.course && !this.handle) {
      try {
        await this.saveCopy();
      } catch (error) {
        this.hooks.message(`Could not save ${this.name}: ${error instanceof Error ? error.message : error}`);
      }
      return;
    }
    if (this.workbook) {
      await this.saveSheet();
      return;
    }
    if (this.path) {
      await this.flushPath();
      return;
    }
    if (this.hooks.pickSavePath) {
      const path = await this.hooks.pickSavePath(this.name);
      if (path) await this.saveAs(path);
      return;
    }
    if (!this.supportsFS) {
      await this.download();
      return;
    }
    if (!this.handle) {
      // Saving a homeless document IS choosing its project folder: the
      // one directory grant covers the file, values.json, and figs/.
      await this.attachFolder('save');
      return;
    }
    // ⌘S and the pill's Save are gestures: the browser's prompt can show.
    if (!(await this.grantWrite())) return;
    if (!this.dirty) return; // the grant wrote it
    const error = await this.writeHandle();
    if (error !== null) this.hooks.message(`Could not save ${this.name}: ${error}`);
  }

  /** Rename, and show the document in the view its new name calls for:
   *  a file renamed to a.csv becomes its grid, one renamed to a.py its
   *  cells. A new document nobody has typed in starts as that kind of
   *  file (an empty table, not a cell marker in a CSV). */
  async rename(newName: string): Promise<boolean> {
    const before = this.name;
    const unsaved = !this.path && !this.handle;
    if (!(await this.renameFile(newName))) return false;
    if (viewOf(before) === viewOf(this.name)) return true;
    let doc = this.hooks.getDoc();
    if (unsaved) {
      const text = serializeDocument(doc);
      if (text === NEW_DOC && !isCellDocument(this.name)) doc = parseDocument('');
      else if (text === '' && isCellDocument(this.name)) doc = parseDocument(NEW_DOC);
    }
    this.hooks.showDoc?.(doc);
    return true;
  }

  /** Rename in place (Chromium handle.move); a name typed without an
   *  extension keeps the file's current one. */
  private async renameFile(newName: string): Promise<boolean> {
    newName = newName.trim();
    if (!newName) return false;
    if (!/\.[^./]+$/.test(newName)) {
      newName += this.name.match(/\.[^./]+$/)?.[0] ?? '.py';
    }
    if (newName === this.name) return true;
    if (this.workbook && !isWorkbook(newName)) {
      this.hooks.message(`${this.name} stays a workbook — ⌘S saves its sheet as CSV`);
      return false;
    }
    if (this.path) {
      const renamed = await this.hooks.renamePath?.(this.path, newName);
      if (!renamed || renamed.error || typeof renamed.path !== 'string') {
        this.hooks.message(`Could not rename: ${renamed?.error ?? 'the engine is not running'}`);
        return false;
      }
      const from = this.path;
      this.path = renamed.path;
      this.name = renamed.name ?? newName;
      if (!this.autosave) this.rememberAutosave(this.path, from);
      if (typeof renamed.modified === 'number') this.diskModified = renamed.modified;
      this.addRecentPath(this.path, this.name);
      this.hooks.onState();
      this.stash();
      this.hooks.onPathChanged?.(this.path);
      return true;
    }
    if (this.handle) {
      if (typeof this.handle.move !== 'function') {
        this.hooks.message('Renaming needs a newer Chrome (FileSystemHandle.move)');
        return false;
      }
      const was = this.name;
      try {
        await this.handle.move(newName);
        // A name that changes what the file is (a.ipynb to a.py, or
        // back) rewrites it as that, as the engine's rename does.
        if (isNotebook(was) !== isNotebook(newName)) await this.write(this.handle);
      } catch (e) {
        console.warn('Rename failed', e);
        this.hooks.message('Could not rename the file');
        return false;
      }
    }
    this.name = newName;
    this.hooks.onState();
    return true;
  }

  // ---------- project folder: the contract ----------

  /** The one-grant entry point: a directory handle covers everything in
   *  it, so attaching the project folder also gives the document a home —
   *  the newest .py inside is opened (intent 'open', untouched doc), or
   *  the current document moves in — with no second permission prompt. */
  async attachFolder(intent: 'open' | 'save' = 'open'): Promise<boolean> {
    if (typeof window.showDirectoryPicker !== 'function') {
      this.hooks.message('Project folders need the File System Access API (Chrome/Edge)');
      return false;
    }
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await window.showDirectoryPicker!({
        mode: 'readwrite',
        id: 'knuth-project',
        // Open the picker AT the current file's own folder (a launched or
        // opened file's handle is a valid startIn hint) — the usual case
        // is one click to confirm.
        startIn: this.handle ?? undefined,
      });
    } catch (e) {
      if ((e as DOMException)?.name !== 'AbortError') console.warn(e);
      return false;
    }
    this.dir = dir;
    void idbSet('lastDir', dir).catch(() => undefined);
    void this.rememberFolder(dir);
    try {
      if (!this.handle) {
        // Never load over unsaved work, and a SAVE never opens someone
        // else's file: the current document moves in instead.
        const newest = intent === 'save' || this.dirty ? null : await this.newestPy(dir);
        if (newest) {
          await this.loadHandle(newest);
        } else {
          this.handle = await dir.getFileHandle(this.name, { create: true });
          void idbSet('last', this.handle).catch(() => undefined);
          await this.write(this.handle);
          this.dirty = false;
          this.writeBlocked = false;
          this.hooks.message(`${this.name} lives in ${dir.name} now`);
          void this.addRecent(this.handle, this.name);
        }
        this.hooks.onState();
        return true;
      }
    } catch (e) {
      console.warn('Folder adoption failed', e);
    }
    this.hooks.onState();
    this.hooks.message(`Project folder: ${dir.name} — values.json and figs/ stay fresh`);
    return true;
  }

  private async newestPy(
    dir: FileSystemDirectoryHandle,
  ): Promise<FileSystemFileHandle | null> {
    let best: { handle: FileSystemFileHandle; time: number } | null = null;
    for await (const entry of dir.values()) {
      if (entry.kind !== 'file' || !/\.py$/i.test(entry.name)) continue;
      const handle = entry as FileSystemFileHandle;
      const file = await handle.getFile();
      if (!best || file.lastModified > best.time) {
        best = { handle, time: file.lastModified };
      }
    }
    return best?.handle ?? null;
  }

  /** Browser folder handles use the same ownership rules as shell paths.
   *  writeContract supplies only /<file> and /figs/<safe figure name>. */
  async writeArtifacts(values: Record<string, unknown>, figures: Record<string, string>) {
    const root = this.dir;
    if (!root) return;
    let figs: FileSystemDirectoryHandle | undefined;
    const target = async (path: string) => {
      if (!path.startsWith('/figs/')) return { dir: root, file: path.slice(1) };
      figs ??= await root.getDirectoryHandle('figs', { create: true });
      return { dir: figs, file: path.slice('/figs/'.length) };
    };
    const write = async (path: string, content: string | Blob) => {
      const { dir, file } = await target(path);
      await this.writeFile(dir, file, content);
      return true;
    };
    try {
      await writeContract('', this.course ? null : values, figures, {
        read: async (path) => {
          const { dir, file } = await target(path);
          try {
            const handle = await dir.getFileHandle(file);
            return await (await handle.getFile()).text();
          } catch (error) {
            if ((error as DOMException).name === 'NotFoundError') return null;
            throw error;
          }
        },
        exists: async (path) => {
          const { dir, file } = await target(path);
          try {
            await dir.getFileHandle(file);
            return true;
          } catch (error) {
            if ((error as DOMException).name === 'NotFoundError') return false;
            throw error;
          }
        },
        write,
        writePng: async (path, svg) => write(path, await figurePng(svg)),
        remove: async (path) => {
          const { dir, file } = await target(path);
          try {
            await dir.removeEntry(file);
          } catch (error) {
            if ((error as DOMException).name !== 'NotFoundError') throw error;
          }
          return true;
        },
      });
    } catch (e) {
      console.warn('Contract write failed', e);
      this.hooks.message(`Could not save project files. ${e instanceof Error ? e.message : e}`);
    }
  }

  private async writeFile(dir: FileSystemDirectoryHandle, name: string, text: string | Blob) {
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(text);
    await writable.close();
  }

  // ---------- non-Chromium fallbacks ----------

  private openViaInput() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = ['.py', '.ipynb', ...TEXT_EXTENSIONS].join(',');
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      let text: string;
      try {
        text = await this.readText(file);
      } catch (error) {
        this.hooks.message(`Could not open ${file.name}: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      // With no handle the file cannot be read again: a notebook's own
      // JSON is kept, for the download to be written into.
      this.course = null;
      this.dir = null;
      this.uploaded = isNotebook(file.name) ? { name: file.name, raw: await file.text() } : null;
      this.name = file.name;
      this.workbook = null;
      this.hooks.setDoc(parseDocument(text));
      this.handle = null;
      this.path = null;
      this.dirty = false;
      this.hooks.onState();
    };
    input.click();
  }

  /** Write `text` as `name` in the document's own folder — Export's
   *  Markdown beside the .py, as R Markdown's knit writes beside the .Rmd
   *  — by whichever way the document itself is written: the engine by
   *  path, or the folder the browser was granted. Never over a file that
   *  is there, unless `replace` (Taylor edits the export in Plass).
   *  With no folder at all, the browser downloads it. */
  async writeBeside(name: string, text: string, replace = false): Promise<'written' | 'exists' | 'downloaded' | 'failed'> {
    try {
      if (this.path && this.hooks.savePath && this.hooks.statPath) {
        const folder = dirname(this.path);
        // The document's own separator (a Windows path has only \).
        const sep = this.path.includes('/') ? '/' : '\\';
        const target = folder.endsWith(sep) ? folder + name : folder + sep + name;
        if (!replace) {
          const stat = await this.hooks.statPath(target);
          if (stat?.modified) return 'exists';
        }
        const saved = await this.hooks.savePath(target, text);
        if (!saved || saved.error) {
          this.hooks.message(`Could not export: ${saved?.error ?? 'the engine is not running'}`);
          return 'failed';
        }
        return 'written';
      }
      if (this.dir) {
        if (!replace) {
          try {
            await this.dir.getFileHandle(name);
            return 'exists';
          } catch {
            // Not there: write it.
          }
        }
        await this.writeFile(this.dir, name, text);
        return 'written';
      }
      this.downloadText(name, text, 'text/markdown');
      return 'downloaded';
    } catch (e) {
      console.warn('Export failed', e);
      this.hooks.message(`Could not export ${name}`);
      return 'failed';
    }
  }

  private downloadText(name: string, text: string, type: string) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  /** A notebook opened without a handle (openViaInput), as it was read. */
  private uploaded: { name: string; raw: string } | null = null;

  private async download(name = this.name): Promise<boolean> {
    const type = /\.py$/i.test(name) ? 'text/x-python' : isNotebook(name) ? 'application/x-ipynb+json' : 'text/plain';
    let content: string;
    try {
      content = await this.fileText(name, async () => {
        if (this.course) return this.course.raw ?? null;
        return this.uploaded?.name === name ? this.uploaded.raw : null;
      });
    } catch (error) {
      this.hooks.message(`Could not save ${name}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    const blob = new Blob([content], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    return true;
  }
}
