// The cell document: CodeMirror program/scratch cells and always-editable
// markdown text cells over the format layer, wired to the kernel. Linear
// execution model (DESIGN.md): editing a program cell marks it and
// everything below stale; "run stale" replays in document order. Outputs
// stream in live and are written back into the document as "#->" blocks.
//
// Shortcuts (Jupyter-standard): Cmd-Enter run in place, Shift-Enter run
// and advance (creating a cell at the end), Alt-Enter run and insert
// below. Esc leaves the cell for command mode (A/B insert above/below,
// Y/S/M switch kind, O clears output, D D deletes, Enter edits). New cells
// also come from the "+" in the run buttons' column between cells.

import { minimalSetup, EditorView } from 'codemirror';
import {
  Decoration,
  GutterMarker,
  keymap,
  lineNumberMarkers,
  lineNumbers,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { Compartment, EditorSelection, EditorState as CodeState, Prec, RangeSet, RangeSetBuilder, countColumn, type Extension } from '@codemirror/state';
import { indentLess, indentMore } from '@codemirror/commands';
import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionStatus,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { foldGutter, foldKeymap, indentUnit, type LanguageDescription } from '@codemirror/language';
import { indentationMarkers } from '@replit/codemirror-indentation-markers';
import { python } from '@codemirror/lang-python';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  EditorView as PMEditorView,
  Decoration as PMDecoration,
  DecorationSet as PMDecorationSet,
} from 'prosemirror-view';
import { EditorState, Plugin as PMPlugin, TextSelection, type Command as PMCommand } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { keymap as pmKeymap } from 'prosemirror-keymap';
import { history } from 'prosemirror-history';
import { proseInputRules, proseKeymap, copyTextWithoutItsBlock } from './prose/editing.ts';
import { mdToDoc } from './prose/md-parser.ts';
import { docToMd } from './prose/md-serializer.ts';
import { MathView } from './prose/math-view.ts';
import {
  type Cell,
  type KnuthDocument,
  parseDocument,
  serializeDocument,
  cellCode,
  scratchCode,
  setScratchCode,
  textProse,
  setProse,
  setOutput,
  outputText,
} from './format/percent.ts';
import type { Kernel, NamespaceVar } from './kernel/kernel.ts';
import { findHeader, headerPackages } from './header.ts';
import { GridView, GridHistory, type GridSheets } from './grid.ts';
import { type Surface, codeFind, codeSurface, proseFind, proseSurface } from './find-surfaces.ts';
import { icon } from './icons.ts';
import { indentOf } from './plain-file.ts';
import { clearSafeSvgImages, createSafeSvgImage } from './safe-svg.ts';

// Stored-output cap (the DESIGN.md truncation policy).
const MAX_OUTPUT_LINES = 40;
const MAX_LIVE_OUTPUT_CHARS = 100_000;

// Figure receipt lines in output blocks: figs/<name>.svg references.
const FIG_REF = /^figs\/[\w.-]+\.svg$/;

function truncate(text: string, limitReached = false): string {
  // Memory addresses in reprs change every run; receipts must not churn.
  text = text.replace(/0x[0-9a-fA-F]{6,}/g, '0x…');
  const lines = text.replace(/\n$/, '').split('\n');
  if (lines.length <= MAX_OUTPUT_LINES && !limitReached) return lines.join('\n');
  const kept = lines.slice(0, MAX_OUTPUT_LINES);
  if (limitReached) {
    kept.push('… (output display limit reached)');
  } else {
    kept.push(`… (+${lines.length - MAX_OUTPUT_LINES} more lines)`);
  }
  return kept.join('\n');
}

/** One finished run, for the session's receipt of it (session.ts): which
 *  cell, how long, whether it finished cleanly, what the kernel says it
 *  bound, the figures it drew and their figs/ names, and whether it was
 *  one of a Run all / Run stale (a batch never unfolds a receipt card). */
export interface RunInfo {
  id: string;
  ms: number;
  ok: boolean;
  scratch: boolean;
  bound?: NamespaceVar[];
  figures: string[];
  named: string[];
  batch: boolean;
}

/** A cell as the scroll rail reads it (DocumentView.railCells). */
export interface RailCell {
  id: string;
  kind: Cell['kind'];
  /** cellNumber's: code cells only, 1-based, 0 for cell zero; null for a
   *  text cell. */
  number: number | null;
  row: HTMLElement;
  editor: HTMLElement | null;
  prose: HTMLElement | null;
  /** The code's first line with something on it ('' for none), asked
   *  when a label shows. */
  firstLine: () => string;
  figures: HTMLElement[];
  /** The readout under the cell, when it shows one. */
  output: HTMLElement | null;
  error: boolean;
  running: boolean;
}

/** A cell as Export reads it (exportCells). */
type ExportSource = { kind: 'text'; prose: string } | { kind: 'program'; code: string; figures: string[] };

interface CellView {
  cell: Cell;
  /** The cell's identity for the session's receipts and chips: minted
   *  once per Cell object (a kind switch keeps the view, a delete-restore
   *  the Cell), so a receipt finds its cell again. */
  id: string;
  /** Wrapper: insert strip + the cell row. */
  root: HTMLElement;
  row: HTMLElement;
  body: HTMLElement;
  outEl: HTMLPreElement;
  figsEl: HTMLElement;
  /** SVGs displayed under this cell (stashed so reloads keep them). */
  figSvgs?: string[];
  /** The implicit cell zero: a plain script's whole body (or a jupytext
   *  header) — runnable and editable, but never given a marker or a
   *  stored output block, so the file stays byte-identical. */
  isPreamble?: boolean;
  /** Program/scratch cells (and the source-view pseudo-cell). */
  editor?: EditorView;
  /** Text cells: an always-editable ProseMirror view: no rendered/edit
   *  split, no overlay — the doc it holds IS the cell. */
  prose?: PMEditorView;
  /** The editor as find and replace searches it (find-surfaces.ts). */
  find?: Surface;
  /** Language/placeholder live in a compartment so kind switches keep the
   *  same editor — and with it, the undo history. */
  lang: Compartment;
  stale: boolean;
  running: boolean;
  /** Between runs, on the cell's behalf: uv adding or downloading a
   *  package its import needs, before the cell runs again. */
  working: boolean;
}

/** An empty doc is the schema's default: one paragraph, no content. */
function isEmptyProseDoc(doc: PMNode): boolean {
  const first = doc.firstChild;
  return doc.childCount === 1 && !!first && first.content.size === 0;
}

/** 'Write…' for an empty text cell: a `data-placeholder` node decoration on
 *  the lone empty paragraph (CSS renders it via ::before) — PM's own
 *  trailing-break span keeps the <p> non-empty, so :empty is no use here. */
function textPlaceholder(text: string): PMPlugin {
  return new PMPlugin({
    props: {
      decorations(state) {
        if (!isEmptyProseDoc(state.doc)) return null;
        const first = state.doc.firstChild!;
        return PMDecorationSet.create(state.doc, [
          PMDecoration.node(0, first.nodeSize, { 'data-placeholder': text }),
        ]);
      },
    },
  });
}

type NewCellKind = 'program' | 'scratch' | 'text';

const KIND_MARKERS: Record<NewCellKind, string> = {
  program: '# %%',
  scratch: '# %% scratch',
  text: '# %% [markdown]',
};

// Kind conversion never clobbers a marker carrying a title/attributes.
const BARE_MARKERS = new Set(Object.values(KIND_MARKERS));

/** Wrapped continuations honor the line's indent plus one extra unit, so
 *  the back half of a long line lands deeper than any real code at that
 *  level could (bodies step by exactly 4) — visibly a continuation, the
 *  same idiom as PEP 8's own continuation indents. VS Code calls this
 *  wrappingIndent: 'indent'; vim calls it breakindent. The mechanism is
 *  the classic pair: pad the line block by the hang, pull the first
 *  visual row back by the same amount. */
function hangDeco(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos);
      if (line.length) {
        const hang = /^ */.exec(line.text)![0].length + 4;
        builder.add(
          line.from,
          line.from,
          Decoration.line({
            attributes: {
              style: `text-indent:-${hang}ch;padding-left:calc(${hang}ch + 0.75rem)`,
            },
          }),
        );
      }
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

/** The run control lives IN the line-number gutter, as line 1's marker:
 *  it inherits the column's real width (two digits or three), sits
 *  centered on line 1 — which IS the gutter's center for a one-line
 *  cell — and stays pinned there however tall the cell grows. Its glyph
 *  and colors are CSS (.cell.running flips ▶ to ■). */
class RunMarker extends GutterMarker {
  constructor(private onClick: () => void) {
    super();
  }
  toDOM() {
    // A marker REPLACES the line number it sits on, so the slot carries
    // the digit itself: wherever the button is hidden (source view),
    // line 1 keeps its plain number.
    const slot = document.createElement('span');
    slot.className = 'run-slot';
    const num = document.createElement('span');
    num.className = 'run-num';
    num.textContent = '1';
    const button = document.createElement('button');
    button.className = 'run';
    button.title = 'Run cell (Cmd-Enter) — interrupts while running';
    button.addEventListener('click', (e) => {
      e.preventDefault();
      this.onClick();
    });
    slot.append(num, button);
    return slot;
  }
}

const wrapHang = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = hangDeco(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) this.decorations = hangDeco(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Esc with a code hint still on its way from the kernel (typed, no popup
 *  yet): the hint is dropped and Esc goes on to leave the cell. Without
 *  this the completion keymap (highest precedence) claims an Esc pressed
 *  just after typing to cancel a popup nobody saw. A popup that shows
 *  still takes the first Esc. */
const escapeBeforeHints = Prec.highest(
  keymap.of([
    {
      key: 'Escape',
      run: (cm) => {
        if (completionStatus(cm.state) === 'pending') closeCompletion(cm);
        return false;
      },
    },
  ]),
);

/** Tab as VS Code and Jupyter have it: an open hint is taken; a selection
 *  has its lines indented; a bare caret gets one indent, up to the next
 *  stop of the file's unit. Shift-Tab takes an indent off the lines.
 *  Unbound, Tab left the editor for the next button (the cell's grip). */
function tabIndent(cm: EditorView): boolean {
  if (acceptCompletion(cm)) return true;
  if (cm.state.selection.ranges.some((range) => !range.empty)) return indentMore(cm);
  const unit = cm.state.facet(indentUnit);
  cm.dispatch(
    cm.state.changeByRange((range) => {
      const line = cm.state.doc.lineAt(range.head);
      const column = countColumn(line.text, cm.state.tabSize, range.head - line.from);
      const insert = unit.includes('\t') ? '\t' : ' '.repeat(unit.length - (column % unit.length));
      return {
        changes: { from: range.head, insert },
        range: EditorSelection.cursor(range.head + insert.length),
      };
    }),
    { userEvent: 'input.indent', scrollIntoView: true },
  );
  return true;
}

/** Jedi's kinds, in CodeMirror's icon vocabulary. */
const COMPLETION_KIND: Record<string, string> = {
  module: 'namespace',
  class: 'class',
  function: 'function',
  instance: 'variable',
  statement: 'variable',
  param: 'variable',
  property: 'property',
  keyword: 'keyword',
  path: 'text',
};

export class DocumentView {
  doc: KnuthDocument = parseDocument('# %%\n');
  private views: CellView[] = [];
  private preambleView: CellView | null = null;
  /** Source view: the whole file in one raw editor, markers and receipts
   *  as honest text. Cell view needs markers; source view suits any file. */
  private sourceMode = false;
  /** A non-.py file: always the plain source editor, never the cell
   *  workbench — even if its text happens to contain "# %%" lines. */
  private plainFile = false;
  /** A plain file's grammar (plainGrammarFor), when the editor has one;
   *  its `support` is unset until the grammar's chunk has loaded. */
  private plainGrammar: LanguageDescription | null = null;
  /** A plain file's indent unit, read from the file (indentOf). */
  private plainIndent = '  ';
  /** A .csv/.tsv: its delimiter, and with it a grid view on offer. */
  private gridDelimiter: string | null = null;
  /** An Excel workbook's sheet: the grid alone, read-only, with these
   *  sheets as its tabs. */
  private gridSheets: GridSheets | null = null;
  /** Whether this document offers the toggle between grid and source. */
  private gridOffered = false;
  /** Showing the grid rather than the source editor. */
  private gridMode = false;
  private grid: GridView | null = null;
  private gridHistory = new GridHistory();
  private endZone!: HTMLElement;
  private lastFocused: CellView | null = null;
  /** The cell under the pointer, current for the inserters beside it. */
  private hovered: CellView | null = null;
  /** The selected cell in command mode (Esc); null while editing. */
  private selected: CellView | null = null;
  /** When the first D of D D (delete) was pressed. */
  private firstD = 0;
  /** Cell identities (CellView.id), by the Cell they belong to. */
  private ids = new WeakMap<Cell, string>();
  private nextId = 1;
  /** Inside a Run all / Run stale. */
  private batch = false;
  /** When the last run's outcome came (runCell's receipt time). */
  private lastRunEnd = 0;

  constructor(
    private container: HTMLElement,
    private kernel: Kernel | null,
    private onChange: () => void,
    /** A program cell finished cleanly — namespace/artifacts moved. */
    private onProgramRun?: () => void,
    /** Any code cell finished (ok or not) — the session may have changed;
     *  what the run did, for its receipt. */
    private onRun?: (run: RunInfo) => void,
    /** A structural change happened that the editors' own history cannot
     *  undo (cell deleted, plain file converted to cells); calling
     *  `restore` reverses it. `message` names the ⌘Z on offer. */
    private onUndoable?: (restore: () => void, message: string) => void,
    /** Resolve a figs/<name>.svg receipt to SVG text (project folder). */
    private loadFigure?: (path: string) => Promise<string | null>,
  ) {
    // A historical view has no execution or editing commands.
    if (!kernel) return;
    // Command mode (Jupyter's): Esc out of a cell's editor selects the
    // cell, its row holding the focus so no key types, and the keys act on
    // it (commandKey). Esc is read last, as it bubbles out to the window,
    // and only if nothing claimed it on the way — the completion popup, a
    // menu, the Session card (session.ts): with one of those up, Esc puts
    // it away, and the next Esc leaves the cell. Read on the window, in
    // capture, so a selected cell's keys beat everything else's.
    window.addEventListener('keydown', (e) => this.commandKey(e), { capture: true });
    // ⌘C, ⌘X and ⌘V on a selected cell take the whole cell (clipCell).
    for (const type of ['copy', 'cut', 'paste'] as const) {
      window.addEventListener(type, (e) => this.clipCell(e), { capture: true });
    }
    // The cell under the pointer is current too (paintZones).
    container.addEventListener('mouseover', (e) => {
      const root = (e.target as Element).closest?.('.cell-wrap');
      const v = root ? this.cellViews().find((view) => view.root === root) ?? null : null;
      if (v !== this.hovered) {
        this.hovered = v;
        this.paintZones();
      }
    });
    container.addEventListener('mouseleave', () => {
      this.hovered = null;
      this.paintZones();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      if (this.sourceMode || this.gridMode) return;
      const v = this.cellViews().find((view) => view.editor?.hasFocus || view.prose?.hasFocus());
      if (!v) return;
      e.preventDefault();
      this.select(v);
    });
  }

  /** Find and replace (find-bar.ts) is told when what it searches may
   *  have changed: an edit, a selection, a cell added, moved or gone,
   *  another view. */
  onFind?: () => void;

  /** What find and replace searches, in document order: the grid, or the
   *  editor of every cell showing (the whole file's, in the source view). */
  findSurfaces(): Surface[] {
    if (this.gridMode) return this.grid ? [this.grid] : [];
    return this.cellViews().flatMap((v) => (v.find ? [v.find] : []));
  }

  /** Every cell view in document order, cell zero first when it shows. */
  private cellViews(): CellView[] {
    const p = this.preambleView;
    return p && !p.root.classList.contains('packages-folded') ? [p, ...this.views] : [...this.views];
  }

  private select(v: CellView) {
    this.unselect();
    this.selected = v;
    this.firstD = 0;
    this.setCurrent(v);
    v.row.classList.add('selected');
    v.row.tabIndex = -1;
    v.row.focus({ preventScroll: true });
    v.row.scrollIntoView({ block: 'nearest' });
    // A click elsewhere, Tab, an edit: whatever takes the focus ends it.
    v.row.addEventListener('focusout', () => {
      if (this.selected === v) this.unselect();
    }, { once: true });
  }

  private unselect() {
    const v = this.selected;
    if (!v) return;
    this.selected = null;
    v.row.classList.remove('selected');
    v.row.removeAttribute('tabindex');
  }

  /** A key in command mode: A/B insert a code cell above/below, Y (or C),
   *  S, M (or T) switch the kind, O clears the output, D D deletes, Enter
   *  edits, ↑/↓ (or K/J) move, Shift-Enter and ⌘-Enter run. Any other key
   *  passes through untouched (⌘S, ⌘Z, the session's P). */
  private commandKey(e: KeyboardEvent) {
    const v = this.selected;
    if (!v || e.isComposing) return;
    if (document.activeElement !== v.row) {
      this.unselect();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const list = this.cellViews();
    const at = list.indexOf(v);
    let act: (() => void) | null = null;
    if (key === 'Enter' && mod) act = () => void this.runCell(v);
    else if (mod || e.altKey) act = null;
    else if (key === 'Enter' && e.shiftKey) {
      act = () => (v.cell.kind === 'text' ? this.focusAfter(v, true) : this.runAndAdvance(v));
    } else if (key === 'Enter') act = () => this.focusCell(v);
    else if (key === 'a') act = v.isPreamble ? null : () => this.insertBefore(v, 'program');
    else if (key === 'b') act = () => (v.isPreamble ? this.insertAt(0, 'program') : this.insertAfter(v, 'program'));
    else if (key === 'y' || key === 'c') act = () => this.convertKind(v, 'program');
    else if (key === 's') act = () => this.convertKind(v, 'scratch');
    else if (key === 'm' || key === 't') act = () => this.convertKind(v, 'text');
    else if (key === 'o') act = () => this.clearOutputs([v]);
    else if (key === 'ArrowUp' || key === 'k') act = () => list[at - 1] && this.select(list[at - 1]);
    else if (key === 'ArrowDown' || key === 'j') act = () => list[at + 1] && this.select(list[at + 1]);
    else if (key === 'd' && !v.isPreamble) {
      act = () => {
        if (Date.now() - this.firstD > 1000) {
          this.firstD = Date.now();
          return;
        }
        const next = list[at + 1] ?? list[at - 1];
        this.unselect();
        this.remove(v);
        if (next && this.views.length > 0 && next !== v) this.select(next);
      };
    }
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  }

  /** Copy, cut or paste with a cell selected: the whole cell, as the lines
   *  the file holds for it (its marker and source, without the recorded
   *  output), on the system clipboard as plain text. So it pastes into
   *  another Knuth window as the same kind of cell, and into anything
   *  else as the .py text. Pasted cells land below the selected one;
   *  text with no cell marker lands as one code cell. */
  private clipCell(e: ClipboardEvent) {
    const v = this.selected;
    if (!v || document.activeElement !== v.row || !e.clipboardData) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'paste') {
      this.pasteCells(v, e.clipboardData.getData('text/plain'));
      return;
    }
    const lines = v.isPreamble ? [...this.doc.preamble] : [v.cell.marker, ...v.cell.source];
    while (lines.length > 1 && lines[lines.length - 1].trim() === '') lines.pop();
    e.clipboardData.setData('text/plain', lines.join('\n') + '\n');
    if (e.type !== 'cut' || v.isPreamble) return;
    const list = this.cellViews();
    const next = list[list.indexOf(v) + 1] ?? list[list.indexOf(v) - 1];
    this.unselect();
    this.remove(v);
    if (next && this.views.includes(next)) this.select(next);
  }

  private pasteCells(after: CellView, text: string) {
    text = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    if (!text.trim()) return;
    const parsed = parseDocument(text);
    const marked = parsed.cells.length > 0 && parsed.preamble.every((line) => line.trim() === '');
    const cells = marked ? parsed.cells : parseDocument(`# %%\n${text}`).cells;
    let at = after.isPreamble ? 0 : this.views.indexOf(after) + 1;
    const pasted: CellView[] = [];
    for (const cell of cells) {
      const source = [...cell.source];
      while (source.length > 1 && source[source.length - 1].trim() === '') source.pop();
      this.ensureSeparator(this.views[at - 1]);
      this.spliceIn(at, { kind: cell.kind, marker: cell.marker, source, output: [], trailing: [] });
      const view = this.views[at];
      if (at < this.views.length - 1) this.ensureSeparator(view);
      pasted.push(view);
      at += 1;
    }
    this.select(pasted[pasted.length - 1]);
    this.onUndoable?.(
      () => pasted.forEach((view) => this.views.includes(view) && this.remove(view, false)),
      pasted.length > 1 ? `${pasted.length} cells pasted — ⌘Z takes them out` : 'Cell pasted — ⌘Z takes it out',
    );
  }

  /** Switch a cell's kind in place. Program<->scratch keeps the same CM
   *  editor (and its undo history) — only the language compartment and the
   *  chrome change. Any switch across the text/code line rebuilds the
   *  editor outright: CodeMirror and ProseMirror are different widgets,
   *  so undo history does not survive that crossing. */
  convertKind(v: CellView, kind: NewCellKind): void {
    const cell = v.cell;
    if (cell.kind === kind || !BARE_MARKERS.has(cell.marker) || (!v.editor && !v.prose)) return;
    const wasText = cell.kind === 'text';
    const nowText = kind === 'text';
    let text = v.prose ? docToMd(v.prose.state.doc).replace(/\n+$/, '') : (v.editor?.state.doc.toString() ?? '');

    cell.kind = kind;
    cell.marker = KIND_MARKERS[kind];

    if (wasText !== nowText) {
      if (nowText) {
        // Outputs don't survive becoming text; trailing blank lines would
        // turn into '#' lines, so trim them.
        text = text.replace(/\n+$/, '');
        setOutput(cell, null);
        cell.output = [];
        v.outEl.hidden = true;
        v.outEl.textContent = '';
      }
      v.prose?.destroy();
      v.prose = undefined;
      v.editor?.destroy();
      v.editor = undefined;
      this.syncModel(v, text);
      this.buildEditor(v);
    } else {
      v.editor!.dispatch({ effects: v.lang.reconfigure(this.langFor(v)) });
      this.syncModel(v, text);
    }
    v.stale = kind === 'program';
    v.row.className = `cell kind-${kind}`;
    this.refreshRunControl(v);
    this.focusCell(v);
    this.onChange();
    this.onFind?.();
  }

  private langFor(v: CellView): Extension {
    // Code chrome rides the language compartment so a kind switch brings
    // it along: numbers, fold arrows (Python's own parser says what
    // folds — bodies of defs, classes, loops), and indent guides.
    // A plain (non-.py) file is not Python. With a grammar of its own
    // (YAML, Rust, …) it gets the same chrome over that grammar; without
    // one, or until its grammar has loaded, it is numbered, wrapped text.
    const language = this.plainFile ? (this.plainGrammar?.support ?? null) : python();
    const codeChrome: Extension = language
      ? [
          language,
          foldGutter(),
          indentationMarkers({
            colors: {
              light: 'rgba(0, 0, 0, 0.12)',
              dark: 'rgba(255, 255, 255, 0.09)',
              activeLight: 'rgba(0, 0, 0, 0.28)',
              activeDark: 'rgba(255, 255, 255, 0.22)',
            },
          }),
          keymap.of(foldKeymap),
        ]
      : [];
    return [
      codeChrome,
      // CodeMirror's indent-unit facet defaults to TWO spaces and python()
      // does not correct it — auto-indent was stepping by 2, and the
      // indent guides drew a phantom bar at every half level of 4-space
      // code. Python's unit is four; a plain file's is its own.
      indentUnit.of(this.plainFile ? this.plainIndent : '    '),
      wrapHang,
      lineNumbers(),
      this.kernel ? lineNumberMarkers.of(RangeSet.of(
        new RunMarker(() => {
          if (v.running) this.kernel?.interrupt();
          else if (!v.working) void this.runCell(v);
        }).range(0),
      )) : [],
    ];
  }

  /** Editor text -> document model, by the cell's current kind. The
   *  editor never shows separator blank lines; the model re-adds one at
   *  the end (unless the output block's `trailing` already holds it) so
   *  the raw file keeps breathing room between cells. */
  /** The body carries the view for CSS: 'source' strips the notebook
   *  chrome down to one raw editor. data-cells gates the floating toggle
   *  into cell view on whether the text has markers to act on. */
  private syncView() {
    document.body.dataset.view = this.gridMode ? 'grid' : this.sourceMode ? 'source' : '';
    document.body.dataset.cells =
      !this.plainFile && this.doc.cells.length > 0 ? 'true' : '';
    document.body.dataset.plain = this.plainFile ? 'true' : '';
    // data-grid gates the toggle between grid and source the way
    // data-cells gates the one between source and cells.
    document.body.dataset.grid = this.gridOffered ? 'true' : '';
  }

  private syncModel(v: CellView, text: string) {
    if (v.isPreamble) {
      if (this.sourceMode) {
        // Raw edits invalidate the grid's line offsets. Merely toggling
        // views keeps its history intact.
        this.gridHistory.clear();
        // Source view edits the raw file. Reparse for the model — saving
        // serializes it back byte-identically — but never rebuild the
        // view: the editor's undo history survives, and cell view is a
        // deliberate toggle (setSource), not a side effect of typing.
        const raw = text.replace(/\n+$/, '');
        const reparsed = parseDocument(raw === '' ? '' : raw + '\n');
        reparsed.trailingNewline = this.doc.trailingNewline;
        this.doc = reparsed;
        this.syncView();
        return;
      }
      const lines = text.replace(/\n+$/, '').split('\n');
      if (this.views.length > 0) lines.push('');
      this.doc.preamble = lines;
      return;
    }
    if (v.cell.kind === 'text') {
      setProse(v.cell, text);
    } else if (v.cell.kind === 'scratch') {
      setScratchCode(v.cell, text.replace(/\n+$/, ''));
    } else {
      v.cell.source = text.replace(/\n+$/, '').split('\n');
    }
    if (v.cell.output.length === 0) v.cell.source.push('');
  }

  /** Pin the document to the plain source editor (non-.py files), with
   *  the grammar its name calls for. Set before setDoc — it decides which
   *  view the document opens in. A grammar not loaded yet arrives a
   *  moment after the text and is switched into the open editor. */
  setPlain(on: boolean, grammar: LanguageDescription | null = null) {
    this.plainFile = on;
    this.plainGrammar = on ? grammar : null;
    if (!on || !grammar || grammar.support) return;
    grammar.load().then(
      () => {
        if (this.plainGrammar !== grammar) return; // another document since
        for (const v of [this.preambleView, ...this.views]) {
          v?.editor?.dispatch({ effects: v.lang.reconfigure(this.langFor(v)) });
        }
      },
      // A grammar that cannot load leaves the file plain text.
      () => {},
    );
  }

  /** Offer the grid view for a delimited file (.csv/.tsv), given its
   *  delimiter — null for a file with no grid to show. With `sheets`,
   *  the text is a workbook's sheet: shown only as its grid, read-only.
   *  Set before setDoc, like setPlain. */
  setGrid(delimiter: string | null, sheets: GridSheets | null = null) {
    this.gridDelimiter = delimiter;
    this.gridSheets = sheets;
  }

  setDoc(doc: KnuthDocument) {
    this.gridHistory.clear();
    this.doc = doc;
    // Open in the view that fits: cells when the file has markers, the
    // raw source editor when it does not — or always, for a plain file.
    this.sourceMode = this.plainFile || doc.cells.length === 0;
    if (this.plainFile) this.plainIndent = indentOf(serializeDocument(doc));
    // A delimited file opens as its grid, if the table can carry it. A
    // workbook's sheet is only ever its grid: its text is Knuth's reading
    // of the workbook, not a source to edit.
    const grid = this.plainFile && this.gridDelimiter !== null;
    this.gridOffered = grid && !this.gridSheets;
    this.gridMode = grid;
    this.render();
    this.onDocument?.();
  }

  /** Replace the preamble alone — a header the engine grew — without
   *  rebuilding the cells, which may be mid-run: the running cell's
   *  output element must stay the one being written. */
  setPreamble(lines: string[]) {
    if (this.gridMode) {
      this.doc.preamble = lines;
      return;
    }
    if (this.sourceMode) {
      const editor = this.preambleView?.editor;
      const before = this.doc.preamble.join('\n');
      const current = editor?.state.doc.toString() ?? '';
      if (!editor || !current.startsWith(before)) {
        this.doc.preamble = lines;
        this.render();
        return;
      }
      // The listener reparses the model from the edited text.
      editor.dispatch({ changes: { from: 0, to: before.length, insert: lines.join('\n') } });
      return;
    }
    this.doc.preamble = lines;
    const editor = this.preambleView?.editor;
    if (editor) {
      const text = lines.join('\n').replace(/\n+$/, '');
      if (editor.state.doc.toString() !== text) {
        editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
      }
      if (this.preambleView) {
        if (!this.preambleView.root.querySelector(':scope > .packages-summary')) this.foldPackages(this.preambleView);
        else this.paintPackages(this.preambleView);
      }
      return;
    }
    if (!lines.some((line) => line.trim() !== '')) return;
    // The document had no preamble: give it cell zero, above the cells.
    const pseudo: Cell = {
      kind: 'program',
      marker: '',
      source: [...lines],
      output: [],
      trailing: [],
    };
    this.preambleView = this.buildView(pseudo, true);
    (this.views[0]?.root ?? this.endZone).before(this.preambleView.root);
  }

  /** Whether the raw single-editor source view is showing. */
  get isSource(): boolean {
    return this.sourceMode && !this.gridMode;
  }

  /** Switch between the raw source editor and the cell view — or, for a
   *  delimited file, between the source editor and the grid. Cell view
   *  needs markers to act on; without any, the switch refuses. */
  setSource(on: boolean) {
    if (this.gridOffered) {
      if (on === !this.gridMode) return;
      this.gridMode = !on;
      this.render();
      if (this.gridMode) this.grid?.focus();
      else this.focusCell(this.preambleView);
      return;
    }
    if (on === this.sourceMode) return;
    if (!on && (this.plainFile || this.doc.cells.length === 0)) return;
    this.sourceMode = on;
    this.render();
    this.focusCell(this.preambleView ?? this.views[0]);
  }

  private render() {
    for (const v of this.views) {
      clearSafeSvgImages(v.figsEl);
      this.destroyEditors(v);
    }
    if (this.preambleView) clearSafeSvgImages(this.preambleView.figsEl);
    if (this.preambleView) this.destroyEditors(this.preambleView);
    this.grid?.destroy();
    this.grid = null;
    this.views = [];
    this.preambleView = null;
    this.container.textContent = '';
    this.endZone = this.buildZone(null);
    this.container.append(this.endZone);
    this.syncView();
    if (this.gridMode) {
      // The file's physical lines, handed to the grid to edit in place.
      // Each change reparses them for the model (saving serializes it
      // back byte-identically), the way source-view edits do.
      const lines = serializeDocument(this.doc).split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      this.grid = new GridView({
        history: this.gridHistory,
        delimiter: this.gridDelimiter ?? ',',
        lines,
        readOnly: !this.kernel || !!this.gridSheets,
        sheets: this.gridSheets ?? undefined,
        onChange: (edited) => {
          const text =
            edited.length === 0 ? '' : edited.join('\n') + (this.doc.trailingNewline ? '\n' : '');
          const reparsed = parseDocument(text);
          reparsed.trailingNewline = this.doc.trailingNewline;
          this.doc = reparsed;
          this.onChange();
          this.onFind?.();
        },
        onPick: () => this.onFind?.(),
      });
      this.endZone.before(this.grid.root);
      this.onFind?.();
      return;
    }
    if (this.sourceMode) {
      // The whole file in one editor, markers and receipts as honest
      // text; round-tripping makes the reparse on edit lossless.
      const text = serializeDocument(this.doc).replace(/\n+$/, '');
      const pseudo: Cell = {
        kind: 'program',
        marker: '',
        source: text.split('\n'),
        output: [],
        trailing: [],
      };
      this.preambleView = this.buildView(pseudo, true);
      this.endZone.before(this.preambleView.root);
      this.markAllStale();
      this.onFind?.();
      return;
    }
    // The jupytext header (or any preamble) is the implicit cell zero —
    // without this it would render as a blank gap above the first cell.
    if (this.doc.preamble.some((l) => l.trim() !== '')) {
      const pseudo: Cell = {
        kind: 'program',
        marker: '',
        source: [...this.doc.preamble],
        output: [],
        trailing: [],
      };
      this.preambleView = this.buildView(pseudo, true);
      this.endZone.before(this.preambleView.root);
    }
    for (const cell of this.doc.cells) {
      const view = this.buildView(cell);
      this.views.push(view);
      this.endZone.before(view.root);
    }
    // A fresh page means a fresh session: nothing has run yet.
    this.markAllStale();
    this.onFind?.();
  }

  private allRunnable(): CellView[] {
    return this.preambleView ? [this.preambleView, ...this.views] : [...this.views];
  }

  markAllStale() {
    for (const v of this.allRunnable()) {
      if (v.cell.kind === 'program') v.stale = true;
      this.refreshRunControl(v);
    }
  }

  async runAllProgram() {
    this.batch = true;
    try {
      for (const v of this.allRunnable()) {
        if (v.cell.kind !== 'program') continue;
        const outcome = await this.runCell(v);
        if (!outcome) break; // error or interrupt: stop the replay
      }
    } finally {
      this.batch = false;
    }
  }

  /** Clear the stored and shown output of the given cells (all of them by
   *  default) — a running cell keeps its live readout. ⌘Z puts the output
   *  back for any cell still there; the source is never touched, so edits
   *  made in between survive the restore. */
  clearOutputs(only?: CellView[]) {
    const saved: Array<{ v: CellView; stored: string | null; shown: string; error: boolean; figs?: string[] }> = [];
    for (const v of only ?? this.allRunnable()) {
      if (v.running || v.cell.kind === 'text') continue;
      if (!this.showsOutput(v)) continue;
      saved.push({
        v,
        stored: v.cell.output.length > 0 ? outputText(v.cell) : null,
        shown: v.outEl.textContent ?? '',
        error: v.outEl.classList.contains('error'),
        figs: v.figSvgs,
      });
      if (!v.isPreamble) setOutput(v.cell, null);
      v.outEl.textContent = '';
      v.outEl.hidden = true;
      v.outEl.classList.remove('error');
      clearSafeSvgImages(v.figsEl);
      v.figsEl.hidden = true;
      v.figSvgs = undefined;
    }
    if (saved.length === 0) return;
    this.onChange();
    this.onOutputsCleared?.();
    this.onUndoable?.(() => {
      let restored = false;
      for (const { v, stored, shown, error, figs } of saved) {
        // Gone, or run again since: what is there now is newer.
        if (!this.allRunnable().includes(v) || v.running || v.cell.output.length > 0 || !v.outEl.hidden) continue;
        if (stored !== null && !v.isPreamble) setOutput(v.cell, stored);
        v.outEl.textContent = shown;
        v.outEl.hidden = shown === '';
        v.outEl.classList.toggle('error', error);
        // Figures come back as they were shown; a cell whose figures were
        // only receipts (never drawn this session) re-reads them.
        if (figs?.length) this.renderFigures(v, figs);
        else if (stored !== null) this.hydrateOutputs(v);
        restored = true;
      }
      if (!restored) return;
      this.onChange();
      this.onOutputsCleared?.();
    }, saved.length === 1 && only ? 'Output cleared — ⌘Z restores it' : 'Outputs cleared — ⌘Z restores them');
  }

  /** The code cell a right click landed in, and whether it has output to
   *  clear; null outside one (a text cell, the strips between cells). */
  codeCellAt(node: Node): { id: string; hasOutput: boolean } | null {
    const v = this.allRunnable().find((view) => view.row.contains(node));
    if (!v || v.cell.kind === 'text') return null;
    return { id: v.id, hasOutput: this.showsOutput(v) };
  }

  /** Any cell with output to clear (Clear all outputs rests without). */
  get hasOutputs(): boolean {
    return this.allRunnable().some((v) => v.cell.kind !== 'text' && this.showsOutput(v));
  }

  clearOutputOf(id: string) {
    const v = this.allRunnable().find((view) => view.id === id);
    if (v) this.clearOutputs([v]);
  }

  private showsOutput(v: CellView): boolean {
    return v.cell.output.length > 0 || !v.outEl.hidden || !v.figsEl.hidden;
  }

  /** Outputs were cleared or restored outside a run (the scroll rail
   *  repaints its marks). */
  onOutputsCleared?: () => void;

  async runStale() {
    this.batch = true;
    try {
      for (const v of this.allRunnable()) {
        if (v.cell.kind !== 'program' || !v.stale) continue;
        const outcome = await this.runCell(v);
        if (!outcome) break;
      }
    } finally {
      this.batch = false;
    }
  }

  // ---------- cells by identity (the session's receipts and chips) ----------

  /** Every runnable cell's id, in document order (cell zero first). */
  cellIds(): string[] {
    return this.allRunnable().map((v) => v.id);
  }

  /** A code cell's number as the person counts them: the code cells
   *  only, 1-based, the text cells between them uncounted (no number is
   *  drawn on the page, so a student counts the cells that run); 0 is cell
   *  zero, the preamble. Null for a text cell or once the cell is gone. */
  cellNumber(id: string): number | null {
    if (this.preambleView?.id === id) return 0;
    let n = 0;
    for (const v of this.views) {
      if (v.cell.kind !== 'text') n += 1;
      if (v.id === id) return v.cell.kind === 'text' ? null : n;
    }
    return null;
  }

  /** The cell's row (.cell), where its chip lives, or null once it is gone
   *  or not on screen (source and grid views). */
  cellRow(id: string): HTMLElement | null {
    return this.allRunnable().find((v) => v.id === id)?.row ?? null;
  }

  /** The cells as the scroll rail maps them (rail-marks.ts), in document
   *  order, cell zero first: each one's row, its number as cellNumber
   *  counts it, its code's first line, its prose (for the headings), the
   *  figures and the readout under it, and whether its last run raised or
   *  it is running.
   *  Read when the column settles and when a run starts or ends, never on
   *  a keystroke. Empty in source and grid views, which show no cells. */
  railCells(): RailCell[] {
    if (this.sourceMode || this.gridMode) return [];
    let n = 0;
    return this.allRunnable().map((v) => {
      const code = v.cell.kind !== 'text';
      const shown = !v.outEl.hidden;
      return {
        id: v.id,
        kind: v.cell.kind,
        number: v.isPreamble ? 0 : code ? ++n : null,
        row: v.row,
        editor: v.editor?.dom ?? null,
        prose: v.prose?.dom ?? null,
        firstLine: () => {
          const doc = v.editor?.state.doc;
          for (let i = 1; doc && i <= doc.lines; i++) {
            const line = doc.line(i).text;
            if (line.trim() !== '') return line.trim();
          }
          return '';
        },
        figures: v.figsEl.hidden ? [] : ([...v.figsEl.children] as HTMLElement[]),
        output: shown ? v.outEl : null,
        // A cell re-run after it raised keeps the readout's red until the
        // run ends (runCell): while it runs it is running, not raised.
        error: shown && !v.running && v.outEl.classList.contains('error'),
        running: v.running,
      };
    });
  }

  /** The cell the cursor is in, or was last in (a click elsewhere leaves
   *  it there, as the caret stays in a page), by id; null once it is gone. */
  get focusedId(): string | null {
    const v = this.lastFocused;
    return v && this.allRunnable().includes(v) ? v.id : null;
  }

  /** Bring a cell into view and put the cursor in it. */
  goToCell(id: string) {
    const v = this.allRunnable().find((view) => view.id === id);
    if (!v) return;
    v.row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    this.focusCell(v);
  }

  /** A run is starting. A restore can return false to hold off its writes. */
  onRunStart?: (id: string) => boolean | void;
  /** A cell's row was built (render, insert, restore): the session hangs
   *  its chip there. */
  decorate?: (id: string, row: HTMLElement) => void;
  /** A different document (or the same one fresh from disk): every cell is
   *  a new Cell, so no receipt finds its cell again. */
  onDocument?: () => void;

  private idFor(cell: Cell, isPreamble: boolean): string {
    // Cell zero is rebuilt from the preamble on every render: one id for
    // it in cell view; the source view's whole-file editor is no cell.
    if (isPreamble) return this.sourceMode ? 'source' : 'c0';
    let id = this.ids.get(cell);
    if (!id) {
      id = `c${this.nextId++}`;
      this.ids.set(cell, id);
    }
    return id;
  }

  /** A run failed: its traceback, a way to run the cell again, and a way
   *  to show work done on the cell's behalf in the meantime (its spinner). */
  onRunFailed?: (
    traceback: string,
    rerun: () => Promise<boolean>,
    working: (on: boolean) => void,
  ) => void;

  /** A run completed, cleanly or not: the cell's number in the document
   *  (1-based; 0 is the preamble) and whether it finished cleanly. The
   *  shell's autosave record is told (shell.ts, reportCellRun). The
   *  document's number, text cells counted, not the receipt's
   *  (cellNumber): the shell's history view numbers every `# %%` block,
   *  and names the cell a run's commit lit by it. */
  onRunDone?: (cell: number, ok: boolean) => void;

  /** Run one code cell; resolves true when it finished cleanly. */
  private async runCell(v: CellView): Promise<boolean> {
    if (!this.kernel || v.cell.kind === 'text' || v.running) return false;
    if (this.onRunStart?.(v.id) === false) return false;
    const batch = this.batch;
    const started = performance.now();
    v.running = true;
    v.working = false;
    this.refreshRunControl(v);
    v.outEl.textContent = '';
    v.outEl.hidden = false;
    clearSafeSvgImages(v.figsEl);
    v.figsEl.hidden = true;
    v.figSvgs = undefined;
    let text = '';
    let outputLimitReached = false;
    const appendOutput = (chunk: string) => {
      const available = MAX_LIVE_OUTPUT_CHARS - text.length;
      if (available <= 0) {
        outputLimitReached = true;
        return;
      }
      text += chunk.slice(0, available);
      if (chunk.length > available) outputLimitReached = true;
    };
    let named: string[] = [];
    // The figures no variable holds, by the names their drawings give
    // them: files like the named ones, but no name for the session.
    let unnamed: string[] = [];
    let drawn: string[] = [];
    const outcome = await this.kernel.run(
      v.cell.kind === 'scratch' ? scratchCode(v.cell) : cellCode(v.cell),
      {
        onStream: (_which, chunk) => {
          appendOutput(chunk);
          v.outEl.textContent = truncate(text, outputLimitReached);
        },
        onFigures: (svgs, n, files) => {
          this.renderFigures(v, svgs);
          named = n;
          unnamed = files;
          drawn = svgs;
        },
      },
      {
        scratch: v.cell.kind === 'scratch',
        // The header travels with the run: the in-tab Python installs
        // what it declares (the engine reads it from disk itself).
        preamble: this.doc.preamble.join('\n'),
      },
    );
    // The run's own time: the kernel takes runs in order, so one queued
    // behind another started when that one ended, not when it was asked.
    const ended = performance.now();
    const ms = ended - Math.max(started, this.lastRunEnd);
    this.lastRunEnd = ended;
    if (outcome.ok && outcome.result !== null) {
      appendOutput((text === '' || text.endsWith('\n') ? '' : '\n') + outcome.result);
    }
    if (!outcome.ok && outcome.traceback) {
      appendOutput((text === '' || text.endsWith('\n') ? '' : '\n') + outcome.traceback);
    }
    // Stored output = text readout + figure receipts (figs/<name>.svg
    // paths); the visible pre carries only the text — cards carry figures.
    // The preamble cell displays but never stores (no marker to anchor
    // an output block; the file must stay byte-identical).
    const shown = truncate(text, outputLimitReached);
    if (!v.isPreamble) {
      const refs = outcome.ok ? [...named, ...unnamed].map((n) => `figs/${n}.svg`) : [];
      const stored = [shown, ...refs].filter((s) => s !== '').join('\n');
      setOutput(v.cell, stored === '' ? null : stored);
    }
    v.outEl.textContent = shown;
    v.outEl.hidden = shown === '';
    v.outEl.classList.toggle('error', !outcome.ok);
    v.running = false;
    if (outcome.ok && v.cell.kind === 'program') v.stale = false;
    this.refreshRunControl(v);
    if (!v.isPreamble) this.onChange();
    if (outcome.ok && v.cell.kind === 'program') this.onProgramRun?.();
    this.onRun?.({
      id: v.id,
      ms,
      ok: outcome.ok,
      scratch: v.cell.kind === 'scratch',
      bound: outcome.bound,
      figures: drawn,
      named: outcome.ok ? named : [],
      batch,
    });
    this.onRunDone?.(v.isPreamble ? 0 : this.views.indexOf(v) + 1, outcome.ok);
    if (!outcome.ok && outcome.traceback) {
      this.onRunFailed?.(outcome.traceback, () => this.runCell(v), (on) => {
        v.working = on;
        this.refreshRunControl(v);
      });
    }
    return outcome.ok;
  }

  /** Stored output -> display: text lines to the readout, figure receipt
   *  lines resolved from the project folder into cards (when possible). */
  private hydrateOutputs(v: CellView) {
    const lines = outputText(v.cell).split('\n');
    const refs = lines.filter((l) => FIG_REF.test(l.trim()));
    const text = lines.filter((l) => !FIG_REF.test(l.trim())).join('\n');
    v.outEl.textContent = text;
    v.outEl.hidden = text === '';
    if (refs.length > 0 && this.loadFigure) {
      void Promise.all(refs.map((r) => this.loadFigure!(r.trim()))).then((results) => {
        const svgs = results.filter((s): s is string => s !== null && s !== '');
        if (svgs.length > 0) this.renderFigures(v, svgs);
      });
    }
  }

  /** Re-resolve every cell's figure receipts (e.g. after Folder attach). */
  hydrateAll() {
    for (const v of this.views) this.hydrateOutputs(v);
  }

  /** The kernel's SVG renders of the user's figures, shown under the cell. */
  private renderFigures(v: CellView, svgs: string[]) {
    v.figSvgs = svgs;
    clearSafeSvgImages(v.figsEl);
    let rendered = 0;
    for (const svg of svgs) {
      const image = createSafeSvgImage(svg);
      if (!image) continue;
      const holder = document.createElement('div');
      holder.className = 'figure';
      holder.append(image);
      v.figsEl.append(holder);
      rendered += 1;
    }
    v.figsEl.hidden = rendered === 0;
  }

  /** Per-cell displayed figures, for the session stash. */
  collectFigures(): Array<string[] | null> {
    return this.views.map((v) => (v.figSvgs?.length ? v.figSvgs : null));
  }

  /** Reapply stashed figures after a reload's document restore. */
  restoreFigures(figures: Array<string[] | null>) {
    figures.forEach((svgs, i) => {
      const v = this.views[i];
      if (v && svgs?.length) this.renderFigures(v, svgs);
    });
  }

  private runAndAdvance(v: CellView) {
    void this.runCell(v);
    this.focusAfter(v, true);
  }

  private runAndInsertBelow(v: CellView) {
    void this.runCell(v);
    this.insertAfter(v, 'program');
  }

  /** Focus the next cell; optionally create one when v is last. */
  private focusAfter(v: CellView, createAtEnd: boolean) {
    const next = this.views[this.views.indexOf(v) + 1];
    if (next) this.focusCell(next);
    else if (createAtEnd) this.insertAfter(v, 'program');
  }

  /** The focusable widget in a cell, CM or PM alike. */
  private focusCell(v: CellView | null | undefined) {
    if (!v) return;
    if (v.prose) v.prose.focus();
    else v.editor?.focus();
  }

  /** Cursor to the very end of a cell, then focus it — ArrowDown/Backspace
   *  landing in the previous cell should not dump the cursor at its start. */
  private focusCellEnd(v: CellView) {
    if (v.prose) {
      const sel = TextSelection.atEnd(v.prose.state.doc);
      v.prose.dispatch(v.prose.state.tr.setSelection(sel));
      v.prose.focus();
    } else if (v.editor) {
      v.editor.dispatch({ selection: { anchor: v.editor.state.doc.length } });
      v.editor.focus();
    }
  }

  /** Cursor to the very start of a cell, then focus it. */
  private focusCellStart(v: CellView) {
    if (v.prose) {
      const sel = TextSelection.atStart(v.prose.state.doc);
      v.prose.dispatch(v.prose.state.tr.setSelection(sel));
      v.prose.focus();
    } else if (v.editor) {
      v.editor.dispatch({ selection: { anchor: 0 } });
      v.editor.focus();
    }
  }

  /** ArrowUp from the first line of a cell: cursor to the end of whatever
   *  precedes it (another cell, or the preamble). false if there's nothing
   *  above — the arrow key falls through to its ordinary behavior. */
  private moveToPrevEnd(v: CellView): boolean {
    const all = this.allRunnable();
    const prev = all[all.indexOf(v) - 1];
    if (!prev) return false;
    this.focusCellEnd(prev);
    return true;
  }

  /** ArrowDown from the last line of a cell: cursor to the start of
   *  whatever follows it. */
  private moveToNextStart(v: CellView): boolean {
    const all = this.allRunnable();
    const next = all[all.indexOf(v) + 1];
    if (!next) return false;
    this.focusCellStart(next);
    return true;
  }

  // ---------- construction ----------

  private buildView(cell: Cell, isPreamble = false): CellView {
    const root = document.createElement('div');
    root.className = 'cell-wrap';

    const row = document.createElement('div');
    row.className = `cell kind-${cell.kind}`;

    const body = document.createElement('div');
    body.className = 'body';
    const outEl = document.createElement('pre');
    outEl.className = 'output';
    const figsEl = document.createElement('div');
    figsEl.className = 'cell-figures';
    figsEl.hidden = true;

    const v: CellView = {
      cell,
      id: this.idFor(cell, isPreamble),
      root,
      row,
      body,
      outEl,
      figsEl,
      lang: new Compartment(),
      stale: false,
      running: false,
      working: false,
      isPreamble,
    };

    const label = document.createElement('div');
    label.className = 'scratch-label';
    label.textContent = 'scratch';
    body.append(label);
    this.buildEditor(v);

    body.append(figsEl, outEl);
    this.hydrateOutputs(v);

    row.append(body);
    // The grip a cell is dragged by (moving cells, below): in the margin
    // left of the row, shown under the pointer. Cell zero never moves.
    if (this.kernel && !isPreamble) {
      const grip = document.createElement('button');
      grip.type = 'button';
      grip.className = 'cell-grip';
      grip.title = 'Drag to move the cell';
      grip.setAttribute('aria-label', 'Move cell');
      grip.tabIndex = -1; // a pointer's control: Tab passes it by
      grip.innerHTML = '<svg viewBox="0 0 8 14" aria-hidden="true"><circle cx="2" cy="2" r="1.2"/><circle cx="6" cy="2" r="1.2"/><circle cx="2" cy="7" r="1.2"/><circle cx="6" cy="7" r="1.2"/><circle cx="2" cy="12" r="1.2"/><circle cx="6" cy="12" r="1.2"/></svg>';
      grip.addEventListener('pointerdown', (e) => this.startDrag(v, e));
      row.append(grip);
    }
    root.dataset.cell = v.id;
    // No insert strip above the preamble: nothing can precede cell zero.
    if (isPreamble) root.append(row);
    else root.append(this.buildZone(v), row);
    if (isPreamble && !this.sourceMode) this.foldPackages(v);
    if (!this.sourceMode) this.decorate?.(v.id, row);
    return v;
  }

  /** Open or closed, the package header across re-renders of cell zero. */
  private packagesOpen = false;

  /** A preamble holding the package header folds to one line naming the
   *  packages; a click opens the header itself (Taylor, 2026-09-27). The
   *  header is uv's bookkeeping, there to be read now and then, not a cell
   *  to look at every day. Source view always shows everything. */
  private foldPackages(v: CellView) {
    const summary = document.createElement('button');
    summary.type = 'button';
    summary.className = 'packages-summary';
    summary.addEventListener('mousedown', (event) => event.preventDefault());
    summary.addEventListener('click', () => {
      this.packagesOpen = !this.packagesOpen;
      this.paintPackages(v);
    });
    v.root.prepend(summary);
    this.paintPackages(v);
  }

  private paintPackages(v: CellView) {
    const summary = v.root.querySelector<HTMLButtonElement>(':scope > .packages-summary');
    if (!summary) return;
    const lines = this.doc.preamble;
    const hasHeader = findHeader(lines) !== null;
    summary.hidden = !hasHeader;
    v.root.classList.toggle('packages-folded', hasHeader && !this.packagesOpen);
    this.onFind?.();
    if (!hasHeader) return;
    const packages = headerPackages(lines);
    summary.textContent = '';
    const chevron = document.createElement('span');
    chevron.className = 'chevron';
    chevron.textContent = this.packagesOpen ? '▾' : '▸';
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = 'Packages';
    const list = document.createElement('span');
    list.className = 'list';
    list.textContent = packages.length ? packages.join(' · ') : 'none yet';
    summary.append(chevron, label, list);
    summary.title = this.packagesOpen ? 'Hide the package header' : 'Show the package header';
  }

  private buildEditor(v: CellView) {
    if (v.cell.kind === 'text') {
      this.buildProse(v);
      return;
    }
    // Trailing blank lines are inter-cell separators, not content: they
    // stay in the model and out of the editor (phantom empty lines made
    // cell heights and spacing uneven).
    const raw = v.cell.kind === 'scratch' ? scratchCode(v.cell) : cellCode(v.cell);
    const initial = raw.replace(/\n+$/, '');
    v.editor = new EditorView({
      doc: initial,
      extensions: [
        this.kernel ? escapeBeforeHints : CodeState.readOnly.of(true),
        this.kernel ? this.cellKeymap(v) : EditorView.editable.of(false),
        this.kernel ? this.trackFocus(v) : CodeState.changeFilter.of(tr => !tr.docChanged),
        minimalSetup,
        oneDark,
        v.lang.of(this.langFor(v)),
        EditorView.lineWrapping,
        autocompletion({ override: [(context) => this.completions(context)], icons: true }),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          this.syncModel(v, update.state.doc.toString());
          this.markStaleFrom(v); // no-op for scratch
          this.onChange();
        }),
        codeFind(() => this.onFind?.()),
      ],
    });
    v.find = codeSurface(v.editor, v.row);
    v.body.append(v.editor.dom);
  }

  /** Code hints: what fits at the cursor, from the live session (the
   *  kernel's knuth.complete — Jedi, or the standard library's completer).
   *  Offered after a "." or two typed letters, and on Ctrl-Space. */
  private async completions(context: CompletionContext): Promise<CompletionResult | null> {
    if (this.plainFile || !this.kernel?.complete || !this.kernel.isReady) return null;
    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/);
    const afterDot = context.state.sliceDoc(Math.max(0, (word?.from ?? context.pos) - 1), word?.from ?? context.pos) === '.';
    if (!context.explicit && !afterDot && (!word || word.to - word.from < 2)) return null;
    const result = await this.kernel.complete(context.state.doc.toString(), context.pos);
    if (!result || context.aborted || result.items.length === 0) return null;
    return {
      from: Math.min(result.start, context.pos),
      options: result.items.map((item) => ({ label: item.label, type: COMPLETION_KIND[item.type] ?? 'variable' })),
      validFor: /^[A-Za-z0-9_]*$/,
    };
  }

  /** A text cell is an always-editable ProseMirror view — no rendered/edit
   *  split, no overlay: the doc it holds IS the cell. */
  private buildProse(v: CellView) {
    const state = EditorState.create({
      doc: mdToDoc(textProse(v.cell)).doc,
      plugins: !this.kernel ? [] : [
        // First, so its Shift-Enter/Backspace/arrow bindings beat
        // proseKeymap's own (hard-break Shift-Enter, joining Backspace).
        pmKeymap(this.textCellKeymap(v)),
        proseInputRules,
        proseKeymap,
        history(),
        copyTextWithoutItsBlock(),
        textPlaceholder('Write…'),
        proseFind(() => this.onFind?.()),
      ],
    });
    let view!: PMEditorView;
    view = new PMEditorView(null, {
      state,
      editable: () => this.kernel !== null,
      nodeViews: {
        math_inline: (node, nv, getPos) => new MathView(node, nv, getPos),
        math_display: (node, nv, getPos) => new MathView(node, nv, getPos),
      },
      handleDOMEvents: !this.kernel ? {} : {
        focus: () => {
          this.setCurrent(v);
          return false;
        },
        mousedown: (_pv, event) => this.openLinkOnModifierClick(event),
        // ProseMirror claims every Esc as its own (captureKeyDown), so the
        // window never sees one unclaimed: command mode is entered here,
        // before it, on the same terms (nothing else took the Esc — the
        // Session card, a formula's editor).
        keydown: (_pv, event) => {
          if (event.key !== 'Escape' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
          if (!event.defaultPrevented) {
            event.preventDefault();
            this.select(v);
          }
          return true;
        },
      },
      // Round-trip honesty: reserialize only on a real doc change, never on
      // a bare selection/focus transaction (that would be pointless churn
      // and risks the file changing under a click that touched nothing).
      dispatchTransaction: (tr) => {
        if (!this.kernel && tr.docChanged) return;
        const next = view.state.apply(tr);
        view.updateState(next);
        if (!tr.docChanged) return;
        this.syncModel(v, docToMd(next.doc).replace(/\n+$/, ''));
        this.markStaleFrom(v); // no-op for text
        this.onChange();
      },
    });
    v.prose = view;
    v.find = proseSurface(view, v.row);
    v.body.append(view.dom);
  }

  /** Cmd/Ctrl-click a link to open it beside the app, same as prose links
   *  always have — never inside the contenteditable, which would just move
   *  the caret there. http(s) only; never hand the tab a `window.opener`. */
  private openLinkOnModifierClick(event: MouseEvent): boolean {
    if (!(event.metaKey || event.ctrlKey)) return false;
    const anchor = (event.target as HTMLElement).closest('a[href]');
    if (!anchor) return false;
    const href = anchor.getAttribute('href') ?? '';
    if (!/^https?:\/\//i.test(href)) return false;
    event.preventDefault();
    window.open(href, '_blank', 'noopener');
    return true;
  }

  /** Cell-level bindings for a text cell's PM keymap: the same Shift-Enter/
   *  Mod-Shift-Enter/Backspace/arrow-flow parity every other cell
   *  kind gets from cellKeymap. Mod-Enter (run) is deliberately absent —
   *  text cells don't run, so it falls through as a no-op, same as today. */
  private textCellKeymap(v: CellView): Record<string, PMCommand> {
    return {
      'Shift-Enter': () => {
        this.focusAfter(v, true);
        return true;
      },
      'Mod-Shift-Enter': () => {
        this.insertAfter(v, 'program');
        return true;
      },
      'Backspace': () => this.backspaceOnEmpty(v),
      'ArrowUp': (state, _dispatch, pv) => {
        if (!state.selection.empty || !pv?.endOfTextblock('up')) return false;
        return this.moveToPrevEnd(v);
      },
      'ArrowDown': (state, _dispatch, pv) => {
        if (!state.selection.empty || !pv?.endOfTextblock('down')) return false;
        return this.moveToNextStart(v);
      },
    };
  }

  /** Insert after the cell the user is (or was last) working in. */
  insertRelative(kind: NewCellKind) {
    const anchor =
      this.lastFocused && this.views.includes(this.lastFocused)
        ? this.lastFocused
        : this.views[this.views.length - 1];
    if (anchor) this.insertAfter(anchor, kind);
    else this.insertAtEnd(kind);
  }

  private trackFocus(v: CellView) {
    return EditorView.domEventHandlers({
      focus: () => {
        this.setCurrent(v);
        return false;
      },
    });
  }

  /** This keymap only ever rides a CM editor (program/scratch/the source
   *  pseudo-cell): a kind switch that crosses the text/code line rebuilds
   *  the editor rather than reusing it (convertKind), so `v.cell.kind` is
   *  never 'text' while these closures fire. */
  private cellKeymap(v: CellView) {
    return keymap.of([
      { key: 'Mod-Enter', run: () => (void this.runCell(v), true) },
      { key: 'Shift-Enter', run: () => (this.runAndAdvance(v), true) },
      { key: 'Alt-Enter', run: () => (this.runAndInsertBelow(v), true) },
      { key: 'Mod-Shift-Enter', run: () => (this.insertAfter(v, 'program'), true) },
      { key: 'Backspace', run: () => this.backspaceOnEmpty(v) },
      { key: 'Tab', run: tabIndent, shift: indentLess },
      {
        key: 'ArrowUp',
        run: (cm) => {
          const sel = cm.state.selection.main;
          if (!sel.empty || cm.state.doc.lineAt(sel.head).number !== 1) return false;
          return this.moveToPrevEnd(v);
        },
      },
      {
        key: 'ArrowDown',
        run: (cm) => {
          const sel = cm.state.selection.main;
          if (!sel.empty || cm.state.doc.lineAt(sel.head).number !== cm.state.doc.lines) return false;
          return this.moveToNextStart(v);
        },
      },
    ]);
  }

  /** Whether a cell holds no content: the empty CM doc, or PM's schema
   *  default (one paragraph, no content). */
  private isCellEmpty(v: CellView): boolean {
    if (v.prose) return isEmptyProseDoc(v.prose.state.doc);
    return v.editor ? v.editor.state.doc.length === 0 : false;
  }

  /** Destroy whichever editor (CM or PM) a cell holds. */
  private destroyEditors(v: CellView) {
    v.editor?.destroy();
    v.prose?.destroy();
  }

  /** Backspace in an empty cell deletes it (Jupyter's affordance) and
   *  moves focus up; the deletion is restorable via onCellDeleted. */
  private backspaceOnEmpty(v: CellView): boolean {
    if (!this.isCellEmpty(v)) return false;
    if (v.isPreamble) {
      this.doc.preamble = [];
      this.destroyEditors(v);
      v.root.remove();
      this.preambleView = null;
      if (this.views.length === 0) this.insertAtEnd('program');
      else this.focusCell(this.views[0]);
      this.onChange();
      return true;
    }
    if (this.views.length > 1) {
      const prev = this.views[this.views.indexOf(v) - 1] ?? this.views[1];
      this.remove(v);
      this.focusCell(prev);
      return true;
    }
    return false;
  }

  /** The inserter in the gap before `v` (or at the end for null): the
   *  three kinds in a very small cell under the run buttons' column. Only
   *  the gaps beside a current cell show one (paintZones; Taylor,
   *  2026-10-17: always there was too much, hover-only was forgotten). */
  private buildZone(v: CellView | null): HTMLElement {
    const zone = document.createElement('div');
    zone.className = 'insert-zone';
    if (!this.kernel) return zone;
    const inner = document.createElement('div');
    inner.className = 'insert-actions';
    const kinds: Array<[NewCellKind, string, string, string]> = [
      ['program', 'code', 'Code', 'Insert code cell (Esc then A or B)'],
      ['scratch', 'scratch', 'Scratch', 'Insert scratch cell'],
      ['text', 'text', 'Text', 'Insert text cell'],
    ];
    for (const [kind, glyph, label, title] of kinds) {
      const b = document.createElement('button');
      b.className = `k-${kind}`;
      b.title = title;
      b.innerHTML = `${icon(glyph)}<span class="lbl">${label}</span>`;
      b.addEventListener('click', () => {
        if (v) this.insertBefore(v, kind);
        else this.insertAtEnd(kind);
      });
      inner.append(b);
    }
    zone.append(inner);
    return zone;
  }

  /** A cell became current: the cursor went into it, or command mode
   *  selected it. */
  private setCurrent(v: CellView) {
    if (this.lastFocused === v) return;
    this.lastFocused = v;
    this.paintZones();
  }

  /** Light the inserters beside the current cells — the one with the
   *  cursor (or last had it) and the one under the pointer: the gap above
   *  each and the gap below, so two show most of the time and up to four
   *  when the two differ. The top cell has no gap above lit (one there is
   *  still found by pointing at it). */
  private paintZones() {
    const near = new Set<Element>();
    for (const v of [this.lastFocused, this.hovered]) {
      if (!v) continue;
      const i = v.isPreamble ? -1 : this.views.indexOf(v);
      if (i < 0 && !(v.isPreamble && v === this.preambleView)) continue;
      const above = v.root.querySelector(':scope > .insert-zone');
      if (above && (i > 0 || this.preambleView)) near.add(above);
      near.add(this.views[i + 1]?.root.querySelector(':scope > .insert-zone') ?? this.endZone);
    }
    for (const zone of this.container.querySelectorAll('.insert-zone')) zone.classList.toggle('near', near.has(zone));
  }

  // ---------- structure edits ----------

  private newCell(kind: NewCellKind): Cell {
    const marker =
      kind === 'text' ? '# %% [markdown]' : kind === 'scratch' ? '# %% scratch' : '# %%';
    return { kind, marker, source: [''], output: [], trailing: [] };
  }

  /** Keep a blank separator line at the end of the cell above the gap. */
  private ensureSeparator(prev: CellView | undefined) {
    if (!prev) return;
    const seg = prev.cell.output.length ? prev.cell.trailing : prev.cell.source;
    if (seg[seg.length - 1]?.trim() !== '') seg.push('');
  }

  /** Splice a cell into the document, views, and DOM at index i — the one
   *  sequence insertAt and delete-restore share, so they cannot drift. */
  private spliceIn(i: number, cell: Cell) {
    this.doc.cells.splice(i, 0, cell);
    this.syncView();
    const view = this.buildView(cell);
    this.views.splice(i, 0, view);
    if (i + 1 < this.views.length) this.views[i + 1].root.before(view.root);
    else this.endZone.before(view.root);
    if (cell.kind === 'program') {
      view.stale = true;
      this.refreshRunControl(view);
    }
    this.focusCell(view);
    this.paintZones();
    this.onChange();
    this.onFind?.();
  }

  private insertAt(i: number, kind: NewCellKind) {
    this.ensureSeparator(this.views[i - 1]);
    // First cell after a preamble: the preamble supplies the separator.
    if (i === 0 && this.preambleView) {
      const p = this.doc.preamble;
      if (p[p.length - 1]?.trim() !== '') p.push('');
    }
    this.spliceIn(i, this.newCell(kind));
  }

  private insertAfter(v: CellView, kind: NewCellKind) {
    this.insertAt(this.views.indexOf(v) + 1, kind);
  }

  private insertBefore(v: CellView, kind: NewCellKind) {
    this.insertAt(this.views.indexOf(v), kind);
  }

  private insertAtEnd(kind: NewCellKind) {
    this.insertAt(this.views.length, kind);
  }

  private remove(v: CellView, undoable = true) {
    const i = this.views.indexOf(v);
    const cell = v.cell;
    this.doc.cells.splice(i, 1);
    this.syncView();
    this.views.splice(i, 1);
    this.paintStale();
    this.destroyEditors(v);
    v.root.remove();
    if (this.hovered === v) this.hovered = null;
    this.paintZones();
    this.markStaleFromIndex(i);
    this.onChange();
    this.onFind?.();
    if (this.views.length === 0) this.insertAtEnd('program');
    if (undoable) this.onUndoable?.(
      () => this.spliceIn(Math.min(i, this.views.length), cell),
      'Cell deleted — ⌘Z restores it',
    );
  }

  /** The cells as Export reads them (export.ts): a text cell's prose, a
   *  code cell's code and the figures under it; scratch cells and cell
   *  zero are not the document a reader sees. */
  exportCells(): ExportSource[] {
    return this.views.flatMap((v): ExportSource[] => {
      if (v.cell.kind === 'text') return [{ kind: 'text' as const, prose: textProse(v.cell) }];
      if (v.cell.kind === 'program') return [{ kind: 'program' as const, code: cellCode(v.cell), figures: v.figSvgs ?? [] }];
      return [];
    });
  }

  // ---------- moving cells ----------

  /** Move `v` so it ends at index `to` among the cells. The editors move
   *  with their DOM (their undo histories kept); a moved code cell stales
   *  itself and everything below where it left or landed, whichever is
   *  higher, as an edit there would; a text or scratch cell's move stales
   *  nothing. ⌘Z puts it back. */
  moveCell(v: CellView, to: number, undoable = true) {
    const from = this.views.indexOf(v);
    to = Math.max(0, Math.min(to, this.views.length - 1));
    if (from < 0 || from === to || v.isPreamble) return;
    this.doc.cells.splice(from, 1);
    this.views.splice(from, 1);
    this.doc.cells.splice(to, 0, v.cell);
    this.views.splice(to, 0, v);
    (this.views[to + 1]?.root ?? this.endZone).before(v.root);
    // Every cell but the last ends in its blank separator line.
    this.ensureSeparator(this.views[to - 1]);
    if (to < this.views.length - 1) this.ensureSeparator(v);
    if (to === 0 && this.preambleView) {
      const p = this.doc.preamble;
      if (p[p.length - 1]?.trim() !== '') p.push('');
    }
    if (v.cell.kind === 'program') this.markStaleFromIndex(Math.min(from, to));
    v.editor?.requestMeasure();
    this.paintZones();
    this.onChange();
    this.onFind?.();
    v.row.classList.remove('just-moved');
    void v.row.offsetWidth;
    v.row.classList.add('just-moved');
    if (undoable) this.onUndoable?.(() => this.moveCell(v, from, false), 'Cell moved — ⌘Z puts it back');
  }

  /** A grip's drag: the cell dims where it is, a short label of it rides
   *  with the pointer, and a blue line shows the gap it will land in; the
   *  doc scrolls when the pointer nears its top or bottom. Esc, or letting
   *  go where it already is, leaves it. */
  private startDrag(v: CellView, down: PointerEvent) {
    if (down.button !== 0 || this.sourceMode || this.gridMode) return;
    down.preventDefault();
    const grip = down.currentTarget as HTMLElement;
    grip.setPointerCapture(down.pointerId);
    const scroller = this.container.closest<HTMLElement>('#doc') ?? this.container;
    const line = document.createElement('div');
    line.className = 'drop-line';
    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    const first = (v.cell.source.find((l) => l.trim()) ?? '').replace(/^#\s?/, '').trim();
    ghost.append(Object.assign(document.createElement('span'), { className: 'k', textContent: v.cell.kind === 'text' ? 'Text' : v.cell.kind === 'scratch' ? 'Scratch' : 'Code' }));
    ghost.append(Object.assign(document.createElement('span'), { className: 't', textContent: first || 'empty cell' }));
    let started = false;
    let gap = -1;
    let y = down.clientY;
    let x = down.clientX;
    let scrolling = 0;
    const from = () => this.views.indexOf(v);
    const gapAt = (py: number) => {
      for (let i = 0; i < this.views.length; i++) {
        const r = this.views[i].row.getBoundingClientRect();
        if (py < r.top + r.height / 2) return i;
      }
      return this.views.length;
    };
    const place = () => {
      gap = gapAt(y);
      const here = from();
      const still = gap === here || gap === here + 1;
      line.hidden = still;
      if (!still) {
        const rows = this.views.map((w) => w.row.getBoundingClientRect());
        const above = rows[gap - 1];
        const below = rows[gap];
        const at = above && below ? (above.bottom + below.top) / 2 : below ? below.top - 11 : above.bottom + 11;
        const sheet = this.container.getBoundingClientRect();
        line.style.top = `${at - 1}px`;
        line.style.left = `${sheet.left}px`;
        line.style.width = `${sheet.width}px`;
      }
      ghost.style.transform = `translate(${x + 14}px, ${y - 12}px)`;
    };
    const tick = () => {
      const box = scroller.getBoundingClientRect();
      const edge = 56;
      const speed = y < box.top + edge ? -Math.ceil((box.top + edge - y) / 4) : y > box.bottom - edge ? Math.ceil((y - (box.bottom - edge)) / 4) : 0;
      if (speed) {
        scroller.scrollTop += speed;
        place();
      }
      scrolling = requestAnimationFrame(tick);
    };
    const start = () => {
      started = true;
      v.row.classList.add('drag-source');
      document.body.classList.add('cell-dragging');
      document.body.append(line, ghost);
      scrolling = requestAnimationFrame(tick);
    };
    const end = (drop: boolean) => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      if (grip.hasPointerCapture(down.pointerId)) grip.releasePointerCapture(down.pointerId);
      if (!started) return;
      cancelAnimationFrame(scrolling);
      line.remove();
      ghost.remove();
      v.row.classList.remove('drag-source');
      document.body.classList.remove('cell-dragging');
      const here = from();
      if (drop && gap >= 0 && gap !== here && gap !== here + 1) this.moveCell(v, gap > here ? gap - 1 : gap);
    };
    const move = (e: PointerEvent) => {
      x = e.clientX;
      y = e.clientY;
      if (!started && Math.abs(y - down.clientY) + Math.abs(x - down.clientX) < 4) return;
      if (!started) start();
      place();
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      end(false);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  }

  // ---------- staleness ----------

  private markStaleFrom(v: CellView) {
    if (v.cell.kind !== 'program') return; // scratch/text edits stale nothing
    this.markStaleFromIndex(this.views.indexOf(v));
  }

  private markStaleFromIndex(i: number) {
    for (const view of this.views.slice(Math.max(i, 0))) {
      if (view.cell.kind === 'program' && !view.stale) {
        view.stale = true;
        this.refreshRunControl(view);
      }
    }
  }

  get staleCount(): number {
    return this.views.filter((v) => v.stale).length;
  }

  private refreshRunControl(v: CellView) {
    // The control itself is line 1's gutter marker; its glyph and color
    // follow these classes in CSS.
    v.row.classList.toggle('stale', v.stale);
    v.row.classList.toggle('running', v.running);
    v.row.classList.toggle('working', v.working);
    this.paintStale();
  }

  /** How many cells are stale, on the body (data-stale): the rail's Run
   *  stale rests at none (main.ts, paintRail). Written only on change. */
  private paintStale() {
    const count = String(this.staleCount);
    if (document.body.dataset.stale !== count) document.body.dataset.stale = count;
  }
}
