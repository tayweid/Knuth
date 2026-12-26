// The grid: a .csv/.tsv file as a table of cells, each one editable in
// place. Deliberately a viewer with a pen, not a spreadsheet — no
// formulas, sorting or resizing; rows and columns can be added. The grid owns the
// file's physical lines while it is on screen and rewrites only the
// lines of the row a cell belongs to (src/format/csv.ts), so a cell edit
// is a one-line diff; the document view reparses the lines after each
// change and marks the file dirty.
//
// Keys: arrows move, Enter/F2 (or typing) edits, Enter commits and moves
// down (past the last row: appends one), Tab commits and moves right
// (past the end of the first row: a new column),
// Escape reverts, Backspace/Delete clears — and on a row that is already
// entirely empty, removes it.
//
// Read-only, it is a viewer without the pen: an Excel workbook's sheet,
// which Knuth never writes (python/knuth/workbook.py). The arrows and Tab
// still move; nothing edits. Its sheets are tabs under the table.

import { type CsvRow, emptyRow, rowValues, setValue, splitRows } from './format/csv.ts';
import { findInText, replaceInText } from './find.ts';
import type { Surface } from './find-surfaces.ts';

const PAGE_SIZE = 1000;

interface GridChange {
  start: number;
  before: string[];
  after: string[];
  r: number;
  c: number;
}

export class GridHistory {
  undo: GridChange[] = [];
  redo: GridChange[] = [];
  clear() { this.undo = []; this.redo = []; }
}

/** A workbook's sheets: their names in order, the one shown, and what
 *  picking another does. */
export interface GridSheets {
  names: string[];
  current: string;
  pick(name: string): void;
}

export interface GridOptions {
  delimiter: string;
  /** The file's physical lines. The grid edits this array in place. */
  lines: string[];
  history?: GridHistory;
  /** The lines changed (a cell committed, a row added or removed). */
  onChange(lines: string[]): void;
  /** Another cell was picked, under the find bar (find-bar.ts). */
  onPick?(): void;
  /** Shown, never edited. */
  readOnly?: boolean;
  /** Tabs under the table, when there is more than one sheet. */
  sheets?: GridSheets;
}

export class GridView implements Surface {
  readonly root: HTMLElement;
  private table: HTMLTableElement;
  private tbody: HTMLTableSectionElement;
  private rows: CsvRow[];
  private cols: number;
  private pageStart = 0;
  private pager: HTMLElement;
  private history: GridHistory;
  /** The cell being typed into, with its value before the edit. */
  private editing: { td: HTMLTableCellElement; before: string } | null = null;
  /** Find (the section at the end): what is looked for, the cells that
   *  hold it, the one a step took, and whether that one is lit. */
  private query = '';
  private matchCase = false;
  private hits: { r: number; c: number }[] = [];
  private inHand: { r: number; c: number } | null = null;
  private lit = false;

  constructor(private opts: GridOptions) {
    this.history = opts.history ?? new GridHistory();
    this.rows = splitRows(opts.lines, opts.delimiter);
    // An empty file still offers a cell to type into.
    if (this.rows.length === 0) this.rows.push(emptyRow(undefined, 0));
    this.cols = this.rows.reduce((n, row) => Math.max(n, row.raws.length), 1);

    this.root = document.createElement('div');
    this.root.className = 'grid-scroll';
    this.table = document.createElement('table');
    this.table.className = 'grid';
    this.tbody = document.createElement('tbody');
    this.pager = document.createElement('nav');
    this.pager.className = 'grid-pager';
    this.pager.setAttribute('aria-label', 'CSV pages');
    this.table.append(this.tbody);
    this.root.append(this.pager, this.table);
    if (opts.readOnly) this.table.classList.add('read-only');
    if (opts.sheets && opts.sheets.names.length > 1) {
      const room = document.createElement('div');
      room.className = 'grid-room';
      this.root.append(this.sheetTabs(opts.sheets), room);
    }
    this.renderPage();
    this.root.addEventListener('keydown', (e) => {
      const key = e.key.toLowerCase();
      if (this.opts.readOnly || !(e.metaKey || e.ctrlKey) || e.altKey || (key !== 'z' && key !== 'y')) return;
      e.preventDefault();
      e.stopPropagation();
      this.commit();
      this.restore(key === 'y' || e.shiftKey);
    }, { capture: true });

    this.table.addEventListener('mousedown', (e) => this.onMouseDown(e));
    this.table.addEventListener('dblclick', (e) => {
      const td = this.cellOf(e.target);
      if (td && !this.editing && !this.opts.readOnly) this.startEdit(td);
    });
    this.table.addEventListener('keydown', (e) => this.onKeyDown(e));
    this.table.addEventListener('focusin', (e) => {
      // A cell picked by hand is where the next step of a find starts.
      const td = this.cellOf(e.target);
      if (!td || !this.inHand) return;
      const at = this.position(td);
      if (at.r === this.inHand.r && at.c === this.inHand.c) return;
      this.inHand = null;
      this.opts.onPick?.();
    });
    this.table.addEventListener('focusout', (e) => {
      // Leaving the cell commits it — unless focus is only moving to
      // another cell we are about to handle ourselves.
      if (this.editing && e.target === this.editing.td) this.commit();
    });
  }

  focus() {
    const at = this.inHand ?? { r: this.pageStart, c: 0 };
    this.cellAt(at.r, at.c)?.focus();
  }

  destroy() {
    this.root.remove();
  }

  // ---------- rendering ----------

  private renderPage() {
    this.pageStart = Math.min(this.pageStart, Math.floor((this.rows.length - 1) / PAGE_SIZE) * PAGE_SIZE);
    const end = Math.min(this.pageStart + PAGE_SIZE, this.rows.length);
    this.tbody.replaceChildren();
    for (let r = this.pageStart; r < end; r++) this.tbody.append(this.buildRow(r, this.rows[r]));
    this.pager.replaceChildren();
    this.pager.hidden = this.rows.length <= PAGE_SIZE;
    const label = document.createElement('span');
    label.textContent = `Rows ${this.pageStart + 1}–${end} of ${this.rows.length}`;
    const button = (text: string, start: number, disabled: boolean) => {
      const el = document.createElement('button');
      el.textContent = text;
      el.disabled = disabled;
      el.addEventListener('click', () => {
        this.commit();
        this.pageStart = start;
        this.renderPage();
        this.root.scrollTop = 0;
        this.cellAt(this.pageStart, 0)?.focus();
      });
      return el;
    };
    this.pager.append(
      button('Previous', this.pageStart - PAGE_SIZE, this.pageStart === 0),
      label,
      button('Next', this.pageStart + PAGE_SIZE, end === this.rows.length),
    );
    if (this.query) this.paint(this.lit);
  }

  private sheetTabs(sheets: GridSheets): HTMLElement {
    const nav = document.createElement('nav');
    nav.className = 'grid-sheets';
    nav.setAttribute('aria-label', 'Sheets');
    for (const name of sheets.names) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.textContent = name;
      if (name === sheets.current) tab.setAttribute('aria-current', 'true');
      else tab.addEventListener('click', () => sheets.pick(name));
      nav.append(tab);
    }
    return nav;
  }

  private buildRow(index: number, row: CsvRow): HTMLTableRowElement {
    const tr = document.createElement('tr');
    const num = document.createElement('th');
    num.className = 'rn';
    num.textContent = String(index + 1);
    tr.append(num);
    const values = rowValues(row);
    for (let c = 0; c < this.cols; c++) {
      const td = document.createElement('td');
      td.tabIndex = -1;
      td.textContent = values[c] ?? '';
      tr.append(td);
    }
    return tr;
  }

  // ---------- addressing ----------

  private cellOf(target: EventTarget | null): HTMLTableCellElement | null {
    if (!(target instanceof Element)) return null;
    const td = target.closest('td');
    return td instanceof HTMLTableCellElement && this.table.contains(td) ? td : null;
  }

  private cellAt(r: number, c: number): HTMLTableCellElement | null {
    const tr = this.tbody.rows[r - this.pageStart];
    if (!tr) return null;
    const td = tr.cells[c + 1];
    return td instanceof HTMLTableCellElement && td.tagName === 'TD' ? td : null;
  }

  private position(td: HTMLTableCellElement): { r: number; c: number } {
    const tr = td.parentElement as HTMLTableRowElement;
    return { r: this.pageStart + tr.sectionRowIndex, c: td.cellIndex - 1 };
  }

  // ---------- events ----------

  private onMouseDown(e: MouseEvent) {
    const td = this.cellOf(e.target);
    if (!td) return;
    if (this.editing?.td === td) return; // placing the caret within the edit
    if (this.editing) this.commit();
    // Focus the cell as a cell (not a text field) — a double click edits.
    e.preventDefault();
    td.focus();
  }

  private onKeyDown(e: KeyboardEvent) {
    const td = this.cellOf(e.target);
    if (!td) return;
    if (this.editing) {
      this.onEditKey(e, td);
      return;
    }
    const { r, c } = this.position(td);
    switch (e.key) {
      case 'ArrowUp':
        this.move(r - 1, c, e);
        return;
      case 'ArrowDown':
        this.move(r + 1, c, e);
        return;
      case 'ArrowLeft':
        this.move(r, c - 1, e);
        return;
      case 'ArrowRight':
        this.move(r, c + 1, e);
        return;
      case 'Tab':
        if (this.move(r, e.shiftKey ? c - 1 : c + 1, e)) return;
        if (!e.shiftKey && this.addColumn(r)) {
          e.preventDefault();
          return;
        }
        // Off the row's end: wrap to the next (or previous) row.
        this.move(e.shiftKey ? r - 1 : r + 1, e.shiftKey ? this.cols - 1 : 0, e);
        return;
      case 'Enter':
      case 'F2':
        if (this.opts.readOnly) return;
        e.preventDefault();
        this.startEdit(td);
        return;
      case 'Backspace':
      case 'Delete':
        if (this.opts.readOnly) return;
        e.preventDefault();
        if (td.textContent !== '') this.write(td, '');
        else if (this.rowIsEmpty(r)) this.removeRow(r, c);
        return;
      default:
        break;
    }
    // A printable key starts typing into an emptied cell, as in a sheet.
    if (!this.opts.readOnly && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      this.startEdit(td, '');
    }
  }

  private onEditKey(e: KeyboardEvent, td: HTMLTableCellElement) {
    const { r, c } = this.position(td);
    switch (e.key) {
      case 'Enter': {
        e.preventDefault();
        this.commit();
        // Past the last row, Enter makes a new one: the way rows are added.
        if (r + 1 >= this.rows.length) this.appendRow();
        this.move(r + 1, c);
        return;
      }
      case 'Tab':
        e.preventDefault();
        this.commit();
        if (!this.move(r, e.shiftKey ? c - 1 : c + 1) && (e.shiftKey || !this.addColumn(r))) {
          this.move(e.shiftKey ? r - 1 : r + 1, e.shiftKey ? this.cols - 1 : 0);
        }
        return;
      case 'Escape':
        e.preventDefault();
        this.revert();
        return;
      default:
        return;
    }
  }

  /** Focus the cell at (r, c) if there is one; true when there was. */
  private move(r: number, c: number, e?: KeyboardEvent): boolean {
    if (r < 0 || r >= this.rows.length || c < 0 || c >= this.cols) return false;
    if (r < this.pageStart || r >= this.pageStart + PAGE_SIZE) {
      this.pageStart = Math.floor(r / PAGE_SIZE) * PAGE_SIZE;
      this.renderPage();
    }
    const td = this.cellAt(r, c);
    if (!td) return false;
    e?.preventDefault();
    td.focus();
    td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }

  // ---------- editing ----------

  private record(change: GridChange) {
    this.history.undo.push(change);
    this.history.redo = [];
  }

  private restore(redo: boolean) {
    const from = redo ? this.history.redo : this.history.undo;
    const to = redo ? this.history.undo : this.history.redo;
    const change = from.pop();
    if (!change) return;
    const remove = redo ? change.before : change.after;
    const insert = redo ? change.after : change.before;
    // Keep exact physical lines, including original quoting and CRLF.
    this.opts.lines.splice(change.start, remove.length, ...insert);
    to.push(change);
    this.rows = splitRows(this.opts.lines, this.opts.delimiter);
    if (!this.rows.length) this.rows.push(emptyRow(undefined, 0));
    this.cols = this.rows.reduce((n, row) => Math.max(n, row.raws.length), 1);
    const r = Math.min(change.r, this.rows.length - 1);
    this.pageStart = Math.floor(r / PAGE_SIZE) * PAGE_SIZE;
    this.renderPage();
    this.move(r, Math.min(change.c, this.cols - 1));
    this.opts.onChange(this.opts.lines);
  }

  private startEdit(td: HTMLTableCellElement, initial?: string) {
    const before = td.textContent ?? '';
    this.editing = { td, before };
    if (initial !== undefined) td.textContent = initial;
    td.classList.add('editing');
    td.contentEditable = 'plaintext-only';
    td.focus();
    // Caret at the end: editing appends unless the user moves it.
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(td);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  private stopEdit(): HTMLTableCellElement | null {
    const edit = this.editing;
    if (!edit) return null;
    this.editing = null;
    edit.td.contentEditable = 'false';
    edit.td.classList.remove('editing');
    return edit.td;
  }

  private commit() {
    const before = this.editing?.before;
    const td = this.stopEdit();
    if (!td) return;
    const value = td.textContent ?? '';
    if (value !== before) this.write(td, value);
  }

  private revert() {
    const before = this.editing?.before ?? '';
    const td = this.stopEdit();
    if (!td) return;
    td.textContent = before;
    td.focus();
  }

  /** Put a value in a cell: the row's own lines rewritten, nothing else. */
  private write(td: HTMLTableCellElement, value: string) {
    const { r, c } = this.position(td);
    const row = this.rows[r];
    this.record({ start: row.start, before: this.opts.lines.slice(row.start, row.start + row.count), after: this.set(r, c, value), r, c });
    td.textContent = value;
    this.opts.onChange(this.opts.lines);
  }

  /** The row's lines rewritten for one value, unrecorded; returns them. */
  private set(r: number, c: number, value: string): string[] {
    const row = this.rows[r];
    const fresh = setValue(row, c, value, this.opts.delimiter);
    this.opts.lines.splice(row.start, row.count, ...fresh);
    const delta = fresh.length - row.count;
    row.count = fresh.length;
    if (delta) for (let i = r + 1; i < this.rows.length; i++) this.rows[i].start += delta;
    return fresh.slice();
  }

  private rowIsEmpty(r: number): boolean {
    return this.rows[r].raws.every((raw) => raw === '');
  }

  private appendRow() {
    const last = this.rows[this.rows.length - 1];
    const start = this.opts.lines.length;
    // The placeholder row of an empty file is not a line yet; make it
    // one, so the new row lands after it rather than on it.
    if (this.opts.lines.length === 0) this.opts.lines.push('');
    const row = emptyRow(last, this.opts.lines.length);
    this.rows.push(row);
    this.opts.lines.push(row.eol);
    this.record({ start, before: [], after: this.opts.lines.slice(start), r: this.rows.length - 1, c: 0 });
    this.renderPage();
    this.opts.onChange(this.opts.lines);
  }

  /** Tab past the end of the first row makes a new column: the way
   *  columns are added, as Enter past the last row adds a row. Only from
   *  a first row whose last cell is filled, so Tab on any other row
   *  still wraps, and an empty new column is not followed by another.
   *  The column is on screen only: no line changes until a cell in it is
   *  typed into, and then only that row's (setValue pads the row). */
  private addColumn(r: number): boolean {
    if (this.opts.readOnly || r !== 0 || !(this.rows[0].raws[this.cols - 1] ?? '')) return false;
    this.cols += 1;
    this.renderPage();
    this.move(0, this.cols - 1);
    return true;
  }

  private removeRow(r: number, c: number) {
    // The last row standing stays: a grid always has a cell to type in.
    if (this.rows.length === 1) return;
    const row = this.rows[r];
    this.record({ start: row.start, before: this.opts.lines.slice(row.start, row.start + row.count), after: [], r, c });
    this.rows.splice(r, 1);
    this.opts.lines.splice(row.start, row.count);
    for (let i = r; i < this.rows.length; i++) this.rows[i].start -= row.count;
    this.renderPage();
    this.opts.onChange(this.opts.lines);
    this.move(Math.min(r, this.rows.length - 1), c);
  }

  // ---------- find and replace (find-bar.ts) ----------
  //
  // A match here is a cell whose value holds the query, as in the Data
  // view's Find; Replace rewrites every occurrence in the cell. The match
  // in hand is a lit cell and not the focus, which stays in the bar.

  get dom(): HTMLElement {
    return this.root;
  }

  get editable(): boolean {
    return !this.opts.readOnly;
  }

  search(query: string, matchCase: boolean): number {
    this.query = query;
    this.matchCase = matchCase;
    this.hits = [];
    for (let r = 0; r < this.rows.length; r++) {
      const values = rowValues(this.rows[r]);
      for (let c = 0; c < values.length; c++) {
        if (findInText(values[c], query, matchCase).length) this.hits.push({ r, c });
      }
    }
    return this.hits.length;
  }

  hand(): number {
    const at = this.inHand;
    return at ? this.hits.findIndex((h) => h.r === at.r && h.c === at.c) : -1;
  }

  /** From the cell a step took, the next one past it; else from the cell
   *  with the focus, itself included going forward. */
  next(dir: 1 | -1): number {
    const focused = this.cellOf(document.activeElement);
    const at = this.inHand ?? (focused ? this.position(focused) : null);
    if (!at) return -1;
    const order = (h: { r: number; c: number }) => h.r - at.r || h.c - at.c;
    if (dir === 1) return this.hits.findIndex((h) => (this.inHand ? order(h) > 0 : order(h) >= 0));
    for (let k = this.hits.length - 1; k >= 0; k--) if (order(this.hits[k]) < 0) return k;
    return -1;
  }

  take(k: number): void {
    const hit = this.hits[k];
    if (!hit) return;
    this.commit();
    this.inHand = { r: hit.r, c: hit.c };
    if (hit.r < this.pageStart || hit.r >= this.pageStart + PAGE_SIZE) {
      this.pageStart = Math.floor(hit.r / PAGE_SIZE) * PAGE_SIZE;
      this.renderPage();
    }
    const td = this.cellAt(hit.r, hit.c);
    if (!td) return;
    // Clear of the bar over the top right corner, and of the row numbers
    // stuck to the left edge.
    const cell = td.getBoundingClientRect();
    const box = this.root.getBoundingClientRect();
    if (cell.top < box.top + 96) this.root.scrollTop -= box.top + 96 - cell.top;
    else if (cell.bottom > box.bottom - 32) this.root.scrollTop += cell.bottom - (box.bottom - 32);
    if (cell.left < box.left + 72) this.root.scrollLeft -= box.left + 72 - cell.left;
    else if (cell.right > box.right - 32) this.root.scrollLeft += cell.right - (box.right - 32);
  }

  paint(lit: boolean): void {
    this.lit = lit;
    for (const td of this.tbody.querySelectorAll('td.find-match, td.find-hand')) td.classList.remove('find-match', 'find-hand');
    const k = lit ? this.hand() : -1;
    const end = this.pageStart + PAGE_SIZE;
    this.hits.forEach((h, i) => {
      if (h.r >= this.pageStart && h.r < end) this.cellAt(h.r, h.c)?.classList.add(i === k ? 'find-hand' : 'find-match');
    });
  }

  /** One cell rewritten, or every one that holds the query, as a single
   *  step of the grid's own undo. */
  replace(k: number, text: string): () => void {
    const picks = k < 0 ? this.hits : this.hits.slice(k, k + 1);
    if (!picks.length || this.opts.readOnly) return () => {};
    this.commit();
    const first = this.rows[picks[0].r];
    const last = this.rows[picks[picks.length - 1].r];
    const before = this.opts.lines.slice(first.start, last.start + last.count);
    for (const { r, c } of picks) {
      const value = rowValues(this.rows[r])[c] ?? '';
      this.set(r, c, replaceInText(value, findInText(value, this.query, this.matchCase), text));
    }
    const change: GridChange = {
      start: first.start,
      before,
      after: this.opts.lines.slice(first.start, last.start + last.count),
      r: picks[0].r,
      c: picks[0].c,
    };
    this.record(change);
    this.renderPage();
    this.opts.onChange(this.opts.lines);
    return () => {
      if (this.history.undo[this.history.undo.length - 1] === change) this.restore(false);
    };
  }

  selectionText(): string {
    return this.editing ? (window.getSelection()?.toString() ?? '') : '';
  }

  clear(): void {
    this.query = '';
    this.hits = [];
    this.inHand = null;
    this.paint(false);
  }
}
