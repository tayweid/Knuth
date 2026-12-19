// The data and figure viewers (RStudio-quality half of the architecture),
// moved from the old side panel (panel.ts) into the Session card's Data
// and Figures tabs (session.ts): they look into the LIVE session
// namespace, not the document. Tabular variables (DataFrame, Series,
// 2-D ndarray) open in the data viewer; data arrives in windows of 100
// rows and the full object never leaves the kernel. Figures render
// through safe-svg (sanitized, an inert image), by name from the kernel
// or, for a run's unnamed figure, from the SVG the run drew.

import type { Kernel, NamespaceVar, TableWindow } from './kernel/kernel.ts';
import { clearSafeSvgImages, createSafeSvgImage } from './safe-svg.ts';
import { icon } from './icons.ts';

const PAGE = 100;

function figureCard(image: HTMLImageElement): HTMLElement {
  const card = document.createElement('div');
  card.className = 'figure';
  image.addEventListener('load', () => {
    if (image.naturalHeight) image.style.setProperty('--figure-ratio', String(image.naturalWidth / image.naturalHeight));
  }, { once: true });
  card.append(image);
  return card;
}

export function isTabular(v: NamespaceVar): boolean {
  return (
    v.type === 'DataFrame' ||
    v.type === 'Series' ||
    (v.type === 'ndarray' && v.shape?.length === 2)
  );
}

export function shapeLabel(v: NamespaceVar): string {
  if (v.shape) return v.shape.join('×');
  if (v.length !== undefined) return String(v.length);
  return '';
}

/** One viewer in one element: the Data tab's (a table, paging) or the
 *  Figures tab's (a figure). `onClose` is told when its ✕ closes it. */
export class Viewer {
  private current: { name: string; rows: number; total: number } | null = null;
  private currentFigure: string | null = null;
  /** A run's own drawing shows (showDrawn): a figure no name holds. */
  private drawn = false;
  // The table's view (Taylor, 2026-12-18; docs/mockups/data-view.html):
  // opened large over the cells' room or small in its card, the column
  // names held at the top or not, the cell picked, and what Find marks.
  // All of it outlives a re-read of the table (a run). A figure opens
  // large too, scaled to fill the room (Taylor, 2026-12-18).
  private large = false;
  private frozen = true;
  private picked: { r: number; c: number } | null = null;
  private query = '';
  private hits: HTMLTableCellElement[] = [];
  private here = -1;
  /** Where the element sits in its card, while it is out of it (large). */
  private home: { parent: Node; next: Node | null } | null = null;
  private readonly largeKey = (e: KeyboardEvent) => this.onKey(e);

  constructor(
    private viewer: HTMLElement,
    private kernel: Kernel,
    private onClose?: () => void,
  ) {
    viewer.classList.add('viewer');
    viewer.hidden = true;
    viewer.addEventListener('keydown', (e) => this.onKey(e));
  }

  /** What is open: a table or a named figure, by name. */
  get showing(): string | null {
    return this.current?.name ?? this.currentFigure;
  }

  /** The namespace moved (a run): refresh (or close) the open view — a
   *  rebound table re-reads its first page, a name gone closes it. */
  async refresh(vars: NamespaceVar[]): Promise<void> {
    if (this.current) {
      const still = vars.find((v) => v.name === this.current!.name && isTabular(v));
      if (still) await this.open(this.current.name);
      else this.closeViewer();
    } else if (this.currentFigure) {
      const still = vars.find((v) => v.name === this.currentFigure && v.figure);
      if (still) await this.openFigure(this.currentFigure);
      else this.closeViewer();
    }
  }

  /** A run's own figures, as it drew them (the receipt's SVGs): for a
   *  figure no name holds, which the kernel cannot render again. */
  showDrawn(svgs: string[], label: string): void {
    this.current = null;
    this.currentFigure = null;
    this.drawn = true;
    clearSafeSvgImages(this.viewer);
    const head = this.figureHead(label);
    const scroller = document.createElement('div');
    scroller.className = 'viewer-scroll';
    for (const svg of svgs) {
      const image = createSafeSvgImage(svg, label);
      if (!image) continue;
      scroller.append(figureCard(image));
    }
    this.viewer.hidden = false;
    this.viewer.append(head, scroller);
    this.paintState();
  }

  close(): void {
    this.closeViewer();
  }

  /** What shows, opened large (a double click on its name). */
  enlarge(): void {
    this.setLarge(true);
  }

  /** A figure's head: its name (a double click opens it large), the
   *  arrows that open it large or put it back, and a ✕ for a named one. */
  private figureHead(label: string, closes = false): HTMLElement {
    const head = document.createElement('div');
    head.className = 'pane-title viewer-head figure-head';
    const title = document.createElement('span');
    title.textContent = label;
    title.title = 'Double-click to open large';
    title.addEventListener('dblclick', () => this.setLarge(true));
    const size = document.createElement('button');
    size.type = 'button';
    size.className = 'v-btn v-size';
    size.addEventListener('click', () => this.setLarge(!this.large));
    head.append(title, size);
    if (closes) {
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'v-close';
      close.textContent = '✕';
      close.title = 'Close viewer';
      close.addEventListener('click', () => this.closeViewer(true));
      head.append(close);
    }
    return head;
  }

  /** RStudio-style plot pane: the figure behind a named variable. */
  async openFigure(name: string): Promise<void> {
    const result = await this.kernel.figure(name);
    if (!result || result.error || !result.svg) {
      this.closeViewer();
      return;
    }
    const image = createSafeSvgImage(result.svg, name);
    if (!image) {
      this.closeViewer();
      return;
    }
    this.current = null;
    this.currentFigure = name;
    this.drawn = false;
    this.viewer.hidden = false;
    clearSafeSvgImages(this.viewer);

    const head = this.figureHead(name, true);

    const scroller = document.createElement('div');
    scroller.className = 'viewer-scroll';
    scroller.append(figureCard(image));

    this.viewer.append(head, scroller);
    this.paintState();
  }

  async open(name: string): Promise<void> {
    const window = await this.kernel.table(name, 0, PAGE);
    if (!window || window.error) {
      this.closeViewer();
      return;
    }
    this.currentFigure = null;
    this.drawn = false;
    if (this.current?.name !== name) {
      this.picked = null;
      this.query = '';
    }
    this.current = { name, rows: window.rows!.length, total: window.total_rows! };
    this.renderViewer(window, false);
  }

  /** The table opened large, over the cells' room (a double click on its
   *  name). */
  async openLarge(name: string): Promise<void> {
    if (this.current?.name !== name) await this.open(name);
    if (this.current?.name === name) this.setLarge(true);
  }

  private async more(): Promise<void> {
    if (!this.current) return;
    const window = await this.kernel.table(this.current.name, this.current.rows, PAGE);
    if (!window || window.error || !window.rows?.length) return;
    this.current.rows += window.rows.length;
    this.renderViewer(window, true);
  }

  private renderViewer(window: TableWindow, append: boolean): void {
    this.viewer.hidden = false;
    let scroller: HTMLElement;
    if (!append) {
      clearSafeSvgImages(this.viewer);

      const head = document.createElement('div');
      head.className = 'viewer-head table-head';
      const name = document.createElement('span');
      name.className = 'v-name';
      name.textContent = window.name!;
      name.title = 'Double-click to open large';
      name.addEventListener('dblclick', () => this.setLarge(true));
      const freeze = document.createElement('button');
      freeze.type = 'button';
      freeze.className = 'v-btn v-freeze';
      freeze.title = 'Keep the column names at the top while the rows scroll';
      freeze.innerHTML = `${icon('toprow')}<span>Top row</span>`;
      freeze.addEventListener('click', () => {
        this.frozen = !this.frozen;
        this.paintState();
      });
      const shape = document.createElement('span');
      shape.className = 'v-shape';
      const colNote =
        window.total_cols! > window.columns!.length
          ? ` (${window.columns!.length} of ${window.total_cols} cols)`
          : '';
      shape.textContent = `${window.total_rows}×${window.total_cols}${colNote}`;
      const find = document.createElement('label');
      find.className = 'v-find';
      const input = document.createElement('input');
      input.type = 'search';
      input.placeholder = 'Find';
      input.setAttribute('aria-label', 'Find in the table');
      input.value = this.query;
      input.addEventListener('input', () => {
        this.query = input.value;
        this.search(true);
      });
      const count = document.createElement('span');
      count.className = 'v-count';
      find.append(input, count);
      const size = document.createElement('button');
      size.type = 'button';
      size.className = 'v-btn v-size';
      size.addEventListener('click', () => this.setLarge(!this.large));
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'v-btn v-close';
      close.textContent = '✕';
      close.title = 'Close viewer';
      close.addEventListener('click', () => this.closeViewer(true));
      head.append(name, freeze, shape, find, size, close);

      scroller = document.createElement('div');
      scroller.className = 'viewer-scroll';
      scroller.tabIndex = -1;
      const table = document.createElement('table');
      table.className = 'data-table';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      hr.append(document.createElement('th')); // index corner
      for (const c of window.columns!) {
        const th = document.createElement('th');
        th.textContent = c;
        hr.append(th);
      }
      thead.append(hr);
      const tbody = document.createElement('tbody');
      tbody.addEventListener('click', (e) => {
        const td = (e.target as Element).closest('td');
        if (!td) return;
        this.pick((td.parentElement as HTMLTableRowElement).sectionRowIndex, td.cellIndex - 1, false);
        scroller.focus({ preventScroll: true });
      });
      table.append(thead, tbody);
      scroller.append(table);

      const foot = document.createElement('div');
      foot.className = 'viewer-foot';
      this.viewer.append(head, scroller, foot);
    } else {
      scroller = this.viewer.querySelector<HTMLElement>('.viewer-scroll')!;
    }

    const tbody = scroller.querySelector('tbody')!;
    window.rows!.forEach((row, i) => {
      const tr = document.createElement('tr');
      const idx = document.createElement('th');
      idx.textContent = window.index![i];
      tr.append(idx);
      for (const cellText of row) {
        const td = document.createElement('td');
        td.textContent = cellText;
        tr.append(td);
      }
      tbody.append(tr);
    });

    const foot = this.viewer.querySelector<HTMLElement>('.viewer-foot')!;
    foot.textContent = '';
    if (this.current && this.current.rows < this.current.total) {
      const more = document.createElement('button');
      more.textContent = `More (${this.current.rows} of ${this.current.total} rows)`;
      more.addEventListener('click', () => void this.more());
      foot.append(more);
    } else if (this.current) {
      foot.textContent = `${this.current.total} rows`;
    }
    this.paintState();
    if (this.picked) this.pick(this.picked.r, this.picked.c, false);
    this.search(false);
  }

  // ---------- the table's view: large, the top row, the pick, Find ----------

  /** Large, the element leaves its card for the body (a card clips what
   *  is in it) and takes the cells' room; small, it goes back where it
   *  was. Esc puts it back, from wherever the focus is. */
  private setLarge(on: boolean): void {
    if (on === this.large || (on && !this.current && !this.currentFigure && !this.drawn)) return;
    this.large = on;
    if (on) {
      this.home = { parent: this.viewer.parentNode!, next: this.viewer.nextSibling };
      document.body.append(this.viewer);
      document.addEventListener('keydown', this.largeKey, true);
    } else {
      document.removeEventListener('keydown', this.largeKey, true);
      this.home?.parent.insertBefore(this.viewer, this.home.next);
      this.home = null;
      this.query = '';
      const input = this.viewer.querySelector<HTMLInputElement>('.v-find input');
      if (input) input.value = '';
      this.search(false);
    }
    this.paintState();
    if (on) this.viewer.querySelector<HTMLElement>('.viewer-scroll')?.focus({ preventScroll: true });
    if (this.picked) this.pick(this.picked.r, this.picked.c);
  }

  private paintState(): void {
    this.viewer.classList.toggle('large', this.large);
    this.viewer.classList.toggle('frozen', this.frozen);
    const freeze = this.viewer.querySelector<HTMLElement>('.v-freeze');
    freeze?.classList.toggle('on', this.frozen);
    freeze?.setAttribute('aria-pressed', String(this.frozen));
    const size = this.viewer.querySelector<HTMLElement>('.v-size');
    if (size) {
      size.innerHTML = icon(this.large ? 'shrink' : 'expand');
      size.title = this.large ? 'Back to the card (Esc)' : 'Open large';
      size.setAttribute('aria-label', size.title);
    }
  }

  /** Pick the cell at row r, column c (of those loaded): the cell filled
   *  and ringed, its row tinted, its row number and column name lit. */
  private pick(r: number, c: number, scroll = true): void {
    const table = this.viewer.querySelector<HTMLTableElement>('.data-table');
    const body = table?.tBodies[0];
    if (!table || !body || !body.rows.length) return;
    for (const el of table.querySelectorAll('.row-on, .cell-on, .col-on')) el.classList.remove('row-on', 'cell-on', 'col-on');
    r = Math.max(0, Math.min(body.rows.length - 1, r));
    const row = body.rows[r];
    c = Math.max(0, Math.min(row.cells.length - 2, c));
    row.classList.add('row-on');
    row.cells[c + 1].classList.add('cell-on');
    table.tHead?.rows[0]?.cells[c + 1]?.classList.add('col-on');
    this.picked = { r, c };
    if (scroll) row.cells[c + 1].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** Mark every loaded cell that holds the query; `go`: on to the first. */
  private search(go: boolean): void {
    const at = this.hits[this.here];
    for (const td of this.hits) td.classList.remove('hit', 'here');
    const q = this.query.trim().toLowerCase();
    this.hits = q
      ? [...this.viewer.querySelectorAll<HTMLTableCellElement>('.data-table td')].filter((td) => td.textContent!.toLowerCase().includes(q))
      : [];
    for (const td of this.hits) td.classList.add('hit');
    this.here = go || !at ? -1 : this.hits.indexOf(at);
    if (go) this.step(1);
    else this.paintCount();
  }

  private step(by: number): void {
    if (this.hits.length) {
      this.hits[this.here]?.classList.remove('here');
      this.here = (this.here + by + this.hits.length) % this.hits.length;
      const td = this.hits[this.here];
      this.pick((td.parentElement as HTMLTableRowElement).sectionRowIndex, td.cellIndex - 1);
    }
    this.paintCount();
  }

  private paintCount(): void {
    this.hits[this.here]?.classList.add('here');
    const count = this.viewer.querySelector<HTMLElement>('.v-count');
    if (!count) return;
    count.textContent = !this.query.trim() ? '' : !this.hits.length ? 'none' : this.here < 0 ? String(this.hits.length) : `${this.here + 1} of ${this.hits.length}`;
  }

  /** Keys on the table: the arrows move the pick; in Find, Enter goes to
   *  the next match (Shift-Enter the last); large, ⌘F is Find and Esc
   *  empties Find, then puts the table back in its card. Heard on the
   *  element, and large on the document too (the focus may be anywhere). */
  private onKey(e: KeyboardEvent): void {
    if (!(this.current || this.large) || e.defaultPrevented || document.body.dataset.view) return;
    const input = this.viewer.querySelector<HTMLInputElement>('.v-find input');
    const inFind = !!input && e.target === input;
    const claim = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (this.large && e.key === 'Escape') {
      claim();
      if (inFind && this.query) {
        input!.value = this.query = '';
        this.search(false);
      } else this.setLarge(false);
      return;
    }
    if (this.large && (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f') {
      claim();
      input?.focus();
      input?.select();
      return;
    }
    if (inFind) {
      if (e.key === 'Enter') {
        claim();
        this.step(e.shiftKey ? -1 : 1);
      }
      return;
    }
    const move = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, number[]>)[e.key];
    if (!move || !this.picked || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!this.large && !this.viewer.contains(e.target as Node)) return;
    claim();
    this.pick(this.picked.r + move[0], this.picked.c + move[1]);
  }

  private closeViewer(asked = false): void {
    this.setLarge(false);
    this.picked = null;
    this.query = '';
    this.hits = [];
    this.here = -1;
    this.drawn = false;
    this.current = null;
    this.currentFigure = null;
    this.viewer.hidden = true;
    clearSafeSvgImages(this.viewer);
    if (asked) this.onClose?.();
  }
}
