// The page's side of the Claerbout shell protocol (APP.md, "Electron, one
// shell for Claerbout"). A Claerbout app's shell exposes, through its
// preload:
//
//   window.claerbout.request(message) → Promise<reply>
//   window.claerbout.on(event, listener) → unsubscribe
//
// Every request is answered, notices (status, error, choose, ready) with
// null. `ready` says the page is listening for a dropped document, for an
// app whose shell opens documents by drop (main.js, dropDocument); Knuth's
// pages never send it.
// Dialogs answer {path} (null when cancelled); file requests answer like
// the engine's files.py replies, so one file manager serves both. Events
// are the shell telling the page something unasked: `setup` ({kind:
// 'progress' | 'failed', text}) on the first-launch screen, and `update`
// ({state, text?, latest?, current?}) as the app checks its site for a
// newer build and installs one (`update` requests: a check, answered
// {state: 'current' | 'available' | 'development' | 'unsupported' |
// 'failed', …}; with action 'install', the install, followed by events
// 'downloading' … 'ready', or 'failed').
//
// `autosave` ({trigger}) is a notice: something happened in the page
// worth a commit on the project's autosave record (docs/AUTOSAVE.md),
// which the shell keeps — it has the filesystem and knows the window's
// document; the page only says when. Knuth sends it when a cell's run
// completes (`reportCellRun`), `cell run [4] (error)` when it raised. A
// shell without the record logs it as unknown and answers null, which is
// nothing to the page.
//
// The record's history view (the shell's README, "The history view";
// docs/mockups/history.md) is the shell's own page, one copy for every
// app. The History tile lays it over the room of this window: `history`
// ({action: 'open', inline: {x, y, width, height}}, the room's box in CSS
// px) has the shell put it there as a view of its own, answered {opened:
// true, inline: true} (where there is no record it opens all the same and
// says why); `bounds` (the same box) moves it as the room's box changes;
// `close` puts it away. The page hears `history` ({kind: 'inline', state:
// 'open' | 'closed'}) whenever it comes or goes, whoever moved it (Escape
// and the close tile are the view's own), so the tile is pressed exactly
// while it is up; and `history` ({kind: 'toggle'}) from View › History…,
// which asks the page to do what its tile does (`inlineHistory`). A shell
// before 0.2.3 answers `open` with {opened: true} and a window of its own;
// one older still answers null. A rewind there asks every window on the
// project first, by the
// event `save` ({id, reason: 'rewind'}), to write its document, and waits
// 3 seconds for `saved` ({id, ok, error?}; ok: false refuses the rewind);
// then, by `reload` ({id, paths, reason, to, app?}: every file written or
// removed, absolute; `app` when another app rewound), each re-reads its
// document if its path is among them. `reload` is not answered
// (`answerRewinds`).
//
// Closing a window (⌘W, the close button, File › Close; ⌘Q and an
// update's relaunch ask every window in turn the same way): the page keeps
// the shell told, by `unsaved` ({unsaved, name, save, label?, detail?};
// `unsavedReporter`), whether closing now would lose work and what the
// close dialog's Save can do: `quiet`, write the file it has; `choose`, ask
// where (it has none); `none`, no Save. The shell answers {guarded: true};
// an older shell answers null, and the page stops telling it. A window
// with unsaved work is not closed at once: the shell first asks for a
// quiet write, by the same `save` event as a rewind with `reason:
// 'close'` and `choose: false`, and closes without a word when it lands;
// otherwise it shows its sheet (Save / Don't Save / Cancel), and Save is
// `save` ({reason: 'close', choose: true}), which may ask where, answered
// ok only once the document is on disk. Neither holds the autosave as a
// rewind's does.
//
// A plain browser tab has no shell: `shell` is null and the page keeps the
// File System Access flow, and Chrome's own "Leave site?" (main.ts).

export interface ShellMessage {
  type:
    | 'open' | 'saveAs' | 'read' | 'write' | 'stat' | 'rename' | 'remove' | 'choose' | 'status' | 'error'
    | 'ready' | 'update' | 'autosave' | 'history' | 'saved' | 'unsaved' | 'document' | 'knuthTrack';
  action?: 'install' | 'open' | 'bounds' | 'close' | 'members' | 'begin' | 'finish' | 'cancel';
  document?: string;
  paths?: string[];
  courseCopy?: boolean;
  token?: string;
  reason?: string;
  /** `history`: the room's box, CSS px, for the view over it. */
  inline?: Box;
  path?: string | null;
  text?: string;
  png?: Uint8Array;
  name?: string;
  python?: string;
  state?: string;
  message?: string;
  /** What happened, for the autosave record's commit message: `cell run [4]`. */
  trigger?: string;
  /** `saved`: the `save` event it answers, and whether the disk holds the
   *  document (with why not). */
  id?: string;
  ok?: boolean;
  error?: string;
  /** `unsaved` (UnsavedState): whether closing now would lose work, and
   *  what the close dialog's Save can do. */
  unsaved?: boolean;
  save?: CloseSave;
  label?: string;
  detail?: string;
}

/** What the close dialog's Save can do: write the document's file without
 *  asking, ask where it goes, or nothing (no Save offered). */
export type CloseSave = 'quiet' | 'choose' | 'none';

/** The `unsaved` report: what closing the window now would lose. */
export interface UnsavedState {
  /** Closing now would lose work. A new document nobody has written in
   *  would not: it closes without asking. */
  unsaved: boolean;
  /** The document's name with its extension, as the dialog says it. */
  name: string;
  save: CloseSave;
  /** The Save button's own words, when the shell's default ("Save…" to
   *  choose, "Save" to write quietly) is not right. */
  label?: string;
  /** The dialog's detail line, when the shell's default is not right. */
  detail?: string;
}

/** `zoom` {step: 1, -1, 0}: the View menu's Zoom In / Out / Actual Size
 *  (shell 0.2.11; column-zoom.ts). */
export type ShellEvent = 'setup' | 'update' | 'save' | 'reload' | 'history' | 'zoom';

/** A box in the page's CSS px: the room's `getBoundingClientRect()`. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A step of the app updating itself, as the shell reports it. */
export interface UpdateStep {
  state: string;
  text?: string;
  percent?: number | null;
  latest?: { version?: string | null; build?: string; built?: string | null };
  current?: { version?: string | null; build?: string | null; built?: string | null };
}

export interface Shell {
  /** Ask the shell and wait for its answer; null when it has none. */
  request<T>(message: ShellMessage): Promise<T | null>;
  /** Tell the shell something without waiting (status, error, choose). */
  notify(message: ShellMessage): void;
  /** The native dialogs: an absolute path, or null if cancelled. */
  pickPath(message: ShellMessage): Promise<string | null>;
  /** The shell's unasked events; returns the unsubscribe. */
  on(event: ShellEvent, listener: (detail: unknown) => void): () => void;
}

export interface ClaerboutBridge {
  request(message: ShellMessage): Promise<unknown>;
  on(event: ShellEvent, listener: (detail: unknown) => void): () => void;
}

export interface ShellHost {
  claerbout?: ClaerboutBridge;
}

function withPath(request: Shell['request']): Shell['pickPath'] {
  return (message) =>
    request<{ path?: string | null }>(message).then((reply) =>
      typeof reply?.path === 'string' && reply.path ? reply.path : null,
    );
}

/** The shell this page runs in, or null in a plain browser tab. */
export function connectShell(host: ShellHost): Shell | null {
  const bridge = host.claerbout;
  if (!bridge) return null;
  const request = <T>(message: ShellMessage) =>
    bridge.request(message).then(
      (reply) => (reply ?? null) as T | null,
      () => null,
    );
  return {
    request,
    notify: (message) => void request(message),
    pickPath: withPath(request),
    on: (event, listener) => bridge.on(event, listener),
  };
}

/** Cells' runs completed (cleanly or not: either way their outputs are
 *  new) and their writes landed: the shell's autosave record gets
 *  `cell run [4]`, the cell's number in the document, or `cell run [1, 2,
 *  3]` for runs reported together, with ` (error)` when any of them
 *  raised, which the history view draws as a red ring. Nothing without a
 *  shell, or with no cells. */
export function reportCellRun(host: Shell | null, cells: readonly number[], raised = false): void {
  if (!host || cells.length === 0) return;
  host.notify({ type: 'autosave', trigger: `cell run [${cells.join(', ')}]${raised ? ' (error)' : ''}` });
}

/** The page's side of the close guard: `report` is called with the page's
 *  state whenever it may have changed, and the shell is told only when it
 *  differs from what it was last told. The first report waits for the
 *  shell's answer: {guarded: true}, and every later change is sent (the
 *  latest state, if it changed while the answer was on its way); an older
 *  shell's null, and nothing more is sent. Without a shell, nothing. */
export interface UnsavedReporter {
  report(state: UnsavedState): void;
  /** Whether the shell guards this window's close: null until its first
   *  answer, false for an older shell (or none). */
  readonly guarded: boolean | null;
}

export function unsavedReporter(host: Shell | null): UnsavedReporter {
  let guarded: boolean | null = host ? null : false;
  let latest: UnsavedState | null = null;
  let told = '';
  let asking = false;
  const key = (state: UnsavedState) =>
    JSON.stringify([state.unsaved, state.name, state.save, state.label ?? '', state.detail ?? '']);
  const tell = (state: UnsavedState) => {
    told = key(state);
    const message: ShellMessage = { type: 'unsaved', unsaved: state.unsaved, name: state.name, save: state.save };
    if (state.label) message.label = state.label;
    if (state.detail) message.detail = state.detail;
    return host!.request<{ guarded?: unknown }>(message);
  };
  const report = (state: UnsavedState) => {
    latest = state;
    if (!host || guarded === false || asking || key(state) === told) return;
    if (guarded) {
      void tell(state);
      return;
    }
    asking = true;
    void tell(state).then((answer) => {
      asking = false;
      guarded = answer?.guarded === true;
      if (guarded && latest) report(latest);
    });
  };
  return {
    report,
    get guarded() {
      return guarded;
    },
  };
}

/** What the page does for a rewind in the history view, and for the
 *  shell's close. */
export interface RewindPage {
  /** The open document's absolute path; null when it has none. */
  path(): string | null;
  /** Write the document now, through ⌘S's write, and hold the autosave
   *  until the rewind's `reload` (or `release`): null once the disk holds
   *  it (at once when nothing is unsaved), else why it could not. */
  save(): Promise<string | null>;
  /** The window is closing: write the document now, holding nothing.
   *  `choose` is the close dialog's Save, which may ask where a document
   *  with no file goes; without it such a document says it has none. Null
   *  once the disk holds it, else why not (the window stays open). */
  saveForClose(choose: boolean): Promise<string | null>;
  /** The rewind is over and did not touch this document: autosave again. */
  release(): void;
  /** Re-read the document from disk and replace it in place; `rewound`
   *  says by whom and to what (`rewindNote`). */
  reload(rewound: string): Promise<void>;
}

/** The same file, as far as a page can tell without the disk: macOS keeps
 *  /tmp, /var and /etc as links into /private, and git names a project by
 *  where the link points, so a rewind's `/private/tmp/x.py` is the
 *  `/tmp/x.py` a launch gave the page; names in one Unicode form. */
export function samePath(a: string, b: string): boolean {
  const plain = (file: string) => file.normalize('NFC').replace(/^\/private(?=\/(?:tmp|var|etc)(?:\/|$))/, '');
  return plain(a) === plain(b);
}

/** A rewind's reload, in words: `Rewound to 1a2b3c4`, or `Rewound by
 *  Plass to 1a2b3c4` when another app made it. */
export function rewindNote(to: unknown, app?: unknown): string {
  const by = typeof app === 'string' && app && app !== 'knuth' ? ` by ${app[0].toUpperCase()}${app.slice(1)}` : '';
  const target = typeof to === 'string' && /^[0-9a-f]{7,64}$/i.test(to) ? ` to ${to.slice(0, 7)}` : '';
  return `Rewound${by}${target}`;
}

/** The page's side of a rewind and of a close: every `save` answered with
 *  `saved` (ok, or ok: false and why) — a close's (`reason: 'close'`) by
 *  `saveForClose`, any other by the rewind's `save` — and every `reload`
 *  naming this document's path re-reads it; any other `reload` only ends
 *  the hold the save began. Returns the unsubscribe. */
export function answerRewinds(host: Shell, page: RewindPage): () => void {
  const offSave = host.on('save', (detail) => {
    const { id, reason, choose } = (detail ?? {}) as { id?: unknown; reason?: unknown; choose?: unknown };
    if (typeof id !== 'string') return;
    void (reason === 'close' ? page.saveForClose(choose === true) : page.save())
      .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
      .then((error) => host.notify(error === null ? { type: 'saved', id, ok: true } : { type: 'saved', id, ok: false, error }));
  });
  const offReload = host.on('reload', (detail) => {
    const { paths, to, app } = (detail ?? {}) as { paths?: unknown; to?: unknown; app?: unknown };
    const mine = page.path();
    const named = !!mine && Array.isArray(paths) && paths.some((file) => typeof file === 'string' && samePath(file, mine));
    if (named) void page.reload(rewindNote(to, app));
    else page.release();
  });
  return () => {
    offSave();
    offReload();
  };
}

/** The `history` request's answer as a sentence for the toast, or null
 *  when the view opened (in the room, or an older shell's window). Today's
 *  shell opens the view even where there is no record, and the view says
 *  why; a shell that answers with the
 *  reason instead (its words: `unsaved`, `refused` with the folder rule,
 *  `off`, `no-git`) has it said here, and an older shell, with no view,
 *  answers null. */
export function historyNote(answer: { opened?: unknown; reason?: unknown; detail?: unknown } | null): string | null {
  if (answer?.opened === true) return null;
  const detail = typeof answer?.detail === 'string' && answer.detail ? answer.detail : null;
  switch (answer?.reason) {
    case 'unsaved':
      return 'No history yet: save the document in a folder of its own, and the record begins';
    case 'refused':
      return `No history here: ${detail ?? 'its folder is not one the record keeps'}`;
    case 'off':
      return 'No history: the autosave record is off';
    case 'no-git':
      return 'No history: the record is kept with git, and this Mac has none';
    default:
      return answer ? 'No history view opened' : 'This Knuth.app has no history view: a newer shell brings it';
  }
}

/** The page's side of the History view in the room: the History tile,
 *  File › History… and the shell's `toggle` (View › History…, ⇧⌘H) all
 *  call `toggle`, which sends `open` with the room's box, or `close` while
 *  the view is up. Whether it is up is the shell's word only (`history
 *  {kind: 'inline', state}`), never the click's, so `paint` is told on
 *  every one of those events and nothing else. `moved` is called when the
 *  room's box may have changed (a ResizeObserver on the room, the window's
 *  resize, a zoom step): while the view is up it sends `bounds`, once a
 *  frame (`frame`), and only for a box that differs from the one last sent
 *  (or at another device pixel ratio). `answered` gets `open`'s answer for
 *  the page to say why there was no view (historyNote). */
export interface InlineHistory {
  readonly shown: boolean;
  toggle(): Promise<void>;
  /** Put the view away, if it is up. */
  close(): void;
  moved(): void;
  dispose(): void;
}

export interface InlineHistoryPage {
  room(): Box;
  /** About to open: the page makes the room what it will be under the
   *  view (the Session column away) before the room is measured. */
  opening?(): void;
  paint(shown: boolean): void;
  answered(answer: { opened?: unknown; inline?: unknown; reason?: unknown; detail?: unknown } | null): void;
  /** The device pixel ratio, which a zoom step changes. */
  ratio?(): number;
  frame?(run: () => void): void;
}

export function inlineHistory(host: Shell, page: InlineHistoryPage): InlineHistory {
  const ratio = page.ratio ?? (() => (typeof window === 'undefined' ? 1 : window.devicePixelRatio));
  const frame = page.frame ?? ((run: () => void) => void requestAnimationFrame(run));
  let shown = false;
  /** A close asked for and not yet answered: no move is sent after it (a
   *  room still moving, the Session column's slide, would otherwise send
   *  bounds behind the close). */
  let closing = false;
  let sent = '';
  let pending = false;
  const measure = () => {
    const r = page.room();
    const box = { x: r.x, y: r.y, width: r.width, height: r.height };
    return { box, key: `${box.x},${box.y},${box.width},${box.height}@${ratio()}` };
  };
  const place = () => {
    if (!shown || closing) return;
    const { box, key } = measure();
    if (key === sent) return;
    sent = key;
    void host.request({ type: 'history', action: 'bounds', inline: box });
  };
  const close = async () => {
    closing = true;
    await host.request({ type: 'history', action: 'close' });
  };
  const toggle = async () => {
    if (shown) {
      await close();
      return;
    }
    page.opening?.();
    const { box, key } = measure();
    sent = key;
    page.answered(await host.request({ type: 'history', action: 'open', inline: box }));
  };
  const off = host.on('history', (detail) => {
    const { kind, state } = (detail ?? {}) as { kind?: unknown; state?: unknown };
    if (kind === 'inline' && (state === 'open' || state === 'closed')) {
      shown = state === 'open';
      closing = false;
      page.paint(shown);
      // The room may have moved between the click and the view.
      place();
    } else if (kind === 'toggle') {
      void toggle();
    }
  });
  return {
    get shown() {
      return shown;
    },
    toggle,
    close: () => {
      if (shown) void close();
    },
    moved: () => {
      if (!shown || pending) return;
      pending = true;
      frame(() => {
        pending = false;
        place();
      });
    },
    dispose: off,
  };
}

export const shell: Shell | null =
  typeof window === 'undefined' ? null : connectShell(window as unknown as ShellHost);
