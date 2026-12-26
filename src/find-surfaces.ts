// Find and replace: the places the bar searches. A surface is one editor
// (a code or scratch cell, the source view, a text cell) or the CSV grid
// (grid.ts); the bar's finder (find-bar.ts) walks them in document order
// and never looks inside one.
//
// A match is painted as a decoration of the editor it is in, a class on a
// span and nothing that takes room, so no line moves while the bar is
// open. The match in hand is also that editor's selection, so closing the
// bar leaves the caret on it.
import { EditorSelection, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { isolateHistory, undo } from '@codemirror/commands';
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Decoration as PMDecoration, DecorationSet as PMDecorationSet, type EditorView as PMEditorView } from 'prosemirror-view';
import { closeHistory, undo as pmUndo } from 'prosemirror-history';
import { type Match, findInDoc, findInText, stepFrom } from './find.ts';

export interface Surface {
  /** Its cell's row (the grid's own box): the surface holding the focus
   *  is where a step starts. */
  readonly dom: HTMLElement;
  /** Whether its text can be replaced. */
  readonly editable: boolean;
  /** Look for `query`; the matches are kept here. Returns how many. */
  search(query: string, matchCase: boolean): number;
  /** The match the selection here is on, or -1. */
  hand(): number;
  /** The match a step lands on from the caret here, or -1 with none that
   *  way. */
  next(dir: 1 | -1): number;
  /** Select match `k` and bring it into view; the focus stays put. */
  take(k: number): void;
  /** Paint the matches kept; `lit` marks the one in hand, which only the
   *  surface in play shows. */
  paint(lit: boolean): void;
  /** Replace match `k`, or every match with -1, as one undo step of its
   *  own. Returns what takes it back, if nothing was typed here since. */
  replace(k: number, text: string): () => void;
  selectionText(): string;
  focus(): void;
  /** The search is over: nothing kept, nothing painted. */
  clear(): void;
}

/** Past this many in one surface, a match is still found and replaced,
 *  not painted. */
const PAINT_LIMIT = 4000;
/** Room kept above and below a match brought into view: the bar sits over
 *  the top of the cells. */
const MARGIN = 96;

const matchMark = Decoration.mark({ class: 'find-match' });
const handMark = Decoration.mark({ class: 'find-hand' });
const setMarks = StateEffect.define<DecorationSet>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setMarks)) return effect.value;
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** A CodeMirror editor's side: the painted matches, and `touched` when
 *  the text or the selection moved under the bar. */
export function codeFind(touched: () => void): Extension {
  return [
    marks,
    EditorView.updateListener.of((update) => {
      if (update.docChanged || update.selectionSet) touched();
    }),
  ];
}

export function codeSurface(view: EditorView, dom: HTMLElement): Surface {
  let matches: Match[] = [];
  let painted = '';
  const selection = () => view.state.selection.main;
  const hand = () => {
    const { from, to } = selection();
    return matches.findIndex((m) => m.from === from && m.to === to);
  };
  const show = (set: DecorationSet, key: string) => {
    if (key === painted) return;
    painted = key;
    view.dispatch({ effects: setMarks.of(set) });
  };
  return {
    dom,
    editable: true,
    search(query, matchCase) {
      matches = findInText(view.state.doc.toString(), query, matchCase);
      return matches.length;
    },
    hand,
    next: (dir) => stepFrom(matches, selection().from, selection().to, dir),
    take(k) {
      const m = matches[k];
      if (!m) return;
      const range = EditorSelection.range(m.from, m.to);
      view.dispatch({
        selection: range,
        effects: EditorView.scrollIntoView(range, { y: 'nearest', yMargin: MARGIN }),
      });
    },
    paint(lit) {
      const k = lit ? hand() : -1;
      const shown = matches.slice(0, PAINT_LIMIT);
      show(
        Decoration.set(shown.map((m, i) => (i === k ? handMark : matchMark).range(m.from, m.to))),
        `${k}:${shown.map((m) => m.from).join(',')}:${shown[0] ? shown[0].to - shown[0].from : 0}`,
      );
    },
    replace(k, text) {
      const picks = k < 0 ? matches : matches.slice(k, k + 1);
      if (!picks.length) return () => {};
      view.dispatch({
        changes: picks.map((m) => ({ from: m.from, to: m.to, insert: text })),
        // One match: the caret after what was written, so the step that
        // follows is to the match after it and never into the new text.
        selection: k < 0 ? undefined : { anchor: picks[0].from + text.length },
        annotations: isolateHistory.of('full'),
        userEvent: 'input.replace',
      });
      const after = view.state.doc;
      return () => {
        if (view.state.doc.eq(after)) undo(view);
      };
    },
    selectionText: () => view.state.sliceDoc(selection().from, selection().to),
    focus: () => view.focus(),
    clear() {
      matches = [];
      show(Decoration.none, '');
    },
  };
}

const proseMarks = new PluginKey<PMDecorationSet>('find');

/** A text cell's side of the same. */
export function proseFind(touched: () => void): Plugin {
  return new Plugin({
    key: proseMarks,
    state: {
      init: () => PMDecorationSet.empty,
      apply: (tr, set) => (tr.getMeta(proseMarks) as PMDecorationSet | undefined) ?? (tr.docChanged ? set.map(tr.mapping, tr.doc) : set),
    },
    props: { decorations: (state) => proseMarks.getState(state) },
    view: () => ({
      update(view, prev) {
        if (view.state.doc !== prev.doc || !view.state.selection.eq(prev.selection)) touched();
      },
    }),
  });
}

/** The nearest box above `el` that scrolls up and down. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let box = el.parentElement; box; box = box.parentElement) {
    const flow = getComputedStyle(box).overflowY;
    if ((flow === 'auto' || flow === 'scroll') && box.scrollHeight > box.clientHeight) return box;
  }
  return null;
}

export function proseSurface(view: PMEditorView, dom: HTMLElement): Surface {
  let matches: Match[] = [];
  let painted = '';
  const hand = () => {
    const { from, to } = view.state.selection;
    return matches.findIndex((m) => m.from === from && m.to === to);
  };
  const show = (set: PMDecorationSet, key: string) => {
    if (key === painted || view.isDestroyed) return;
    painted = key;
    view.dispatch(view.state.tr.setMeta(proseMarks, set).setMeta('addToHistory', false));
  };
  /** The match scrolled clear of the room's edges, as a code cell's is. */
  const reveal = (m: Match) => {
    const scroller = scrollerOf(view.dom);
    if (!scroller) return;
    const rect = view.coordsAtPos(m.from);
    const box = scroller.getBoundingClientRect();
    if (rect.top < box.top + MARGIN) scroller.scrollTop -= box.top + MARGIN - rect.top;
    else if (rect.bottom > box.bottom - MARGIN) scroller.scrollTop += rect.bottom - (box.bottom - MARGIN);
  };
  return {
    dom,
    editable: true,
    search(query, matchCase) {
      matches = findInDoc(view.state.doc, query, matchCase);
      return matches.length;
    },
    hand,
    next: (dir) => stepFrom(matches, view.state.selection.from, view.state.selection.to, dir),
    take(k) {
      const m = matches[k];
      if (!m) return;
      const { state } = view;
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, m.from, m.to)));
      reveal(m);
    },
    paint(lit) {
      const k = lit ? hand() : -1;
      const shown = matches.slice(0, PAINT_LIMIT);
      show(
        PMDecorationSet.create(
          view.state.doc,
          shown.map((m, i) => PMDecoration.inline(m.from, m.to, { class: i === k ? 'find-hand' : 'find-match' })),
        ),
        `${k}:${shown.map((m) => `${m.from}-${m.to}`).join(',')}`,
      );
    },
    replace(k, text) {
      const picks = k < 0 ? matches : matches.slice(k, k + 1);
      if (!picks.length) return () => {};
      let tr = view.state.tr;
      // Last first, so the earlier positions hold. The replacement takes
      // the marks of the text it replaces (insertText); nothing typed is
      // a plain delete, never deleteRange, which would take the emptied
      // block with it.
      for (let i = picks.length - 1; i >= 0; i--) {
        const m = picks[i];
        tr = text ? tr.insertText(text, m.from, m.to) : tr.delete(m.from, m.to);
      }
      if (k >= 0) tr = tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(picks[0].to, 1)));
      view.dispatch(closeHistory(tr));
      const after = view.state.doc;
      return () => {
        if (!view.isDestroyed && view.state.doc.eq(after)) pmUndo(view.state, view.dispatch);
      };
    },
    selectionText: () => view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '\n'),
    focus: () => view.focus(),
    clear() {
      matches = [];
      show(PMDecorationSet.empty, '');
    },
  };
}
