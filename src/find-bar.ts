// Find and replace: the bar at the top right of the cells (Taylor,
// 2026-12-25: "can you add control f to find and replace to knuth?"; the
// form is Plass's bar, Graphite 2026-12-505).
//
// ⌘F opens it with the selection as the query, ⌘G and ⇧⌘G step, Escape
// closes; off the Mac the key is Ctrl, and on the Mac Ctrl+F stays the
// caret's own key (Taylor, 2026-12-26: "i'm meant command f on mac").
// The replace row is behind the chevron and stays as it was left. One
// option, match case.
//
// It searches what can be typed into: every cell of the notebook in
// order (code, scratch, text; never an output), the whole file in the
// source view, the cells of the CSV grid. Each of those is a Surface
// (find-surfaces.ts, grid.ts); the finder here walks them and counts
// across them. Replace All is one ⌘Z, offered in the toast as a deleted
// cell is, since undo is otherwise each cell's own.
import type { Surface } from './find-surfaces.ts';

export interface FindBarHooks {
  /** The surfaces to search, in document order, as they are now. */
  surfaces: () => Surface[];
  /** A Replace All happened; `restore` takes it back. */
  undoable: (restore: () => void, message: string) => void;
  /** Whether the room is the document's (no history view, no large table
   *  with a Find of its own, nothing modal). */
  available: () => boolean;
}

export interface FindBar {
  open(): void;
  close(): void;
  /** What is searched may have changed: an edit, a selection, a cell
   *  added or gone, another view. */
  touched(): void;
}

/** The search across the surfaces. */
class Finder {
  private query = '';
  private matchCase = false;
  private list: Surface[] = [];
  private counts: number[] = [];
  /** The surface in play: the one a match was last taken in, or the one
   *  with the focus. Its selection says which match is in hand. */
  private at: Surface | null = null;
  private queued = false;
  changed: (() => void) | null = null;

  constructor(private hooks: FindBarHooks) {}

  /** Search every surface afresh and paint. */
  private sync() {
    const list = this.hooks.surfaces();
    for (const s of this.list) if (!list.includes(s)) s.clear();
    this.list = list;
    if (!this.query) return;
    const focused = list.find((s) => s.dom.contains(document.activeElement));
    if (focused) this.at = focused;
    else if (this.at && !list.includes(this.at)) this.at = null;
    this.counts = list.map((s) => s.search(this.query, this.matchCase));
    list.forEach((s) => s.paint(s === this.at));
    this.changed?.();
  }

  /** An editor reported a change: once its update is over (an editor
   *  cannot be painted from inside its own update). */
  touched() {
    if (!this.query || this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.sync();
    });
  }

  private take(i: number, k: number) {
    const from = this.list.find((s) => s.dom.contains(document.activeElement));
    this.at = this.list[i];
    this.at.take(k);
    // A step made from inside a cell (⌘G while typing) goes with its
    // match; one made from the bar leaves the focus in the bar.
    if (from && from !== this.at) this.at.focus();
    this.list.forEach((s) => s.paint(s === this.at));
    this.changed?.();
  }

  search(query: string, matchCase: boolean) {
    this.query = query;
    this.matchCase = matchCase;
    this.sync();
    if (!query) {
      for (const s of this.list) s.clear();
      this.counts = [];
      return;
    }
    // The first match at or after the caret; a match already in hand
    // stays in hand while its query is typed on.
    const i = this.at ? this.list.indexOf(this.at) : -1;
    if (i >= 0 && this.at!.hand() >= 0) return;
    this.step(1);
  }

  count() {
    const total = this.counts.reduce((a, b) => a + b, 0);
    const i = this.at ? this.list.indexOf(this.at) : -1;
    const k = i >= 0 ? this.at!.hand() : -1;
    const current = k < 0 ? 0 : this.counts.slice(0, i).reduce((a, b) => a + b, 0) + k + 1;
    return { total, current };
  }

  /** The next match from the caret of the surface in play, then through
   *  the surfaces after it and round to it again. */
  step(dir: 1 | -1) {
    const n = this.list.length;
    if (!n) return;
    const start = Math.max(0, this.at ? this.list.indexOf(this.at) : 0);
    const k = this.at ? this.list[start].next(dir) : dir === 1 && this.counts[start] ? 0 : -1;
    if (k >= 0) return this.take(start, k);
    for (let d = 1; d <= n; d++) {
      const i = (((start + dir * d) % n) + n) % n;
      if (this.counts[i]) return this.take(i, dir === 1 ? 0 : this.counts[i] - 1);
    }
  }

  editable(): boolean {
    return this.list.some((s) => s.editable);
  }

  /** Replace the match in hand and take the next. */
  replace(text: string) {
    const s = this.at;
    const k = s && this.list.includes(s) ? s.hand() : -1;
    if (!s || k < 0) return this.step(1);
    if (!s.editable) return;
    s.replace(k, text);
    this.sync();
    this.step(1);
  }

  replaceAll(text: string) {
    let replaced = 0;
    const undos: (() => void)[] = [];
    this.list.forEach((s, i) => {
      if (!s.editable || !this.counts[i]) return;
      replaced += this.counts[i];
      undos.push(s.replace(-1, text));
    });
    if (!replaced) return;
    this.sync();
    this.hooks.undoable(() => undos.forEach((undo) => undo()), `Replaced ${replaced} — ⌘Z puts ${replaced === 1 ? 'it' : 'them'} back`);
  }

  selectionText(): string {
    const focused = this.hooks.surfaces().find((s) => s.dom.contains(document.activeElement));
    if (focused) this.at = focused;
    return focused?.selectionText() ?? '';
  }

  /** The search is over: no highlights, the focus back in the text. */
  clear() {
    this.query = '';
    this.counts = [];
    const list = this.hooks.surfaces();
    (this.at && list.includes(this.at) ? this.at : list[0])?.focus();
    for (const s of this.list) s.clear();
  }
}

const ICON = {
  chevron: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  up: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3.5 10 8 5.5 12.5 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  down: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3.5 6 8 10.5 12.5 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

export function mountFindBar(hooks: FindBarHooks): FindBar {
  const finder = new Finder(hooks);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const mod = mac ? '⌘' : 'Ctrl+';
  const shift = mac ? '⇧' : 'Shift+';

  const bar = document.createElement('div');
  bar.id = 'find';
  bar.setAttribute('role', 'search');
  bar.hidden = true;
  const button = (cls: string, html: string, title: string, run: () => void) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `find-btn ${cls}`;
    el.innerHTML = html;
    el.title = title;
    el.setAttribute('aria-label', title);
    // Tab moves between the two fields; a press keeps the field's focus.
    el.tabIndex = -1;
    el.addEventListener('mousedown', (e) => e.preventDefault());
    el.addEventListener('click', run);
    return el;
  };
  const field = (cls: string, label: string) => {
    const el = document.createElement('input');
    el.type = 'text';
    el.className = `find-field ${cls}`;
    el.placeholder = label;
    el.setAttribute('aria-label', label);
    el.spellcheck = false;
    el.autocomplete = 'off';
    return el;
  };

  const toggle = button('find-toggle', ICON.chevron, 'Replace', () => showReplace(replaceRow.hidden === true));
  const query = field('find-query', 'Find');
  const count = document.createElement('span');
  count.className = 'find-count';
  count.setAttribute('aria-live', 'polite');
  const caseBtn = button('find-case', 'Aa', 'Match case', () => {
    matchCase = !matchCase;
    caseBtn.setAttribute('aria-pressed', String(matchCase));
    run();
  });
  caseBtn.setAttribute('aria-pressed', 'false');
  const prev = button('find-prev', ICON.up, `Previous (${shift}${mod}G)`, () => step(-1));
  const next = button('find-next', ICON.down, `Next (${mod}G)`, () => step(1));
  const close = button('find-close', ICON.close, 'Close (Esc)', () => api.close());
  const replacement = field('find-replacement', 'Replace');
  const one = button('find-one', 'Replace', 'Replace this match (Enter)', () => finder.replace(replacement.value));
  const every = button('find-every', 'All', `Replace all (${mod}Enter)`, () => finder.replaceAll(replacement.value));

  const findRow = document.createElement('div');
  findRow.className = 'find-row';
  findRow.append(query, count, caseBtn, prev, next, close);
  const replaceRow = document.createElement('div');
  replaceRow.className = 'find-row find-replace';
  replaceRow.hidden = true;
  replaceRow.append(replacement, one, every);
  const rows = document.createElement('div');
  rows.className = 'find-rows';
  rows.append(findRow, replaceRow);
  bar.append(toggle, rows);
  document.body.appendChild(bar);

  let matchCase = false;
  const isOpen = () => !bar.hidden;

  const label = () => {
    const { total, current } = finder.count();
    const none = query.value !== '' && total === 0;
    count.textContent = query.value === '' ? '' : none ? 'No results' : current ? `${current} of ${total}` : String(total);
    bar.classList.toggle('find-none', none);
    for (const el of [prev, next]) el.disabled = total === 0;
    for (const el of [one, every]) el.disabled = total === 0 || !finder.editable();
  };
  finder.changed = label;
  const run = () => {
    finder.search(query.value, matchCase);
    label();
  };
  const step = (dir: 1 | -1) => {
    if (!isOpen() || query.value === '') return api.open();
    finder.step(dir);
    label();
  };
  const showReplace = (on: boolean) => {
    replaceRow.hidden = !on;
    toggle.setAttribute('aria-expanded', String(on));
    if (!on && document.activeElement === replacement) query.focus();
  };

  const api: FindBar = {
    open() {
      const picked = finder.selectionText();
      bar.hidden = false;
      if (picked && picked.length <= 200 && !picked.includes('\n')) query.value = picked;
      run();
      query.focus();
      query.select();
    },
    close() {
      if (!isOpen()) return;
      bar.hidden = true;
      finder.clear();
    },
    touched() {
      if (isOpen()) finder.touched();
    },
  };

  query.addEventListener('input', run);
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      api.close();
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      if (e.target === replacement) {
        if (mac ? e.metaKey : e.ctrlKey) finder.replaceAll(replacement.value);
        else finder.replace(replacement.value);
        label();
      } else step(e.shiftKey ? -1 : 1);
    }
  });

  // ⌘F, ⌘G and ⇧⌘G (Ctrl off the Mac), from any editor or the bar.
  // Capture phase, stopped here: no editor and not the browser's own
  // find sees them.
  window.addEventListener(
    'keydown',
    (e) => {
      if (!(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'g' && (key !== 'f' || e.shiftKey)) return;
      if (!hooks.available()) return;
      e.preventDefault();
      e.stopPropagation();
      if (key === 'f') api.open();
      else step(e.shiftKey ? -1 : 1);
    },
    { capture: true },
  );

  return api;
}
