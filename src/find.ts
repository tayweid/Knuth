// Find and replace: where a text occurs. No DOM and no editor, so the node
// tests load it; the places it is looked for are find-surfaces.ts (a code
// cell, a text cell) and grid.ts (the CSV grid), and the bar is
// find-bar.ts. Plass's find.ts, with a plain-text search beside the
// document one.
import type { Node as PMNode } from 'prosemirror-model';

export interface Match {
  from: number;
  to: number;
}

/** Stands in for an inline node that is not text. */
const ATOM = '\ufffc';

/** The text as the search compares it, character for character (the
 *  length never changes, so an offset in the folded text is an offset in
 *  the text): a no-break space is a space and a curly quote its straight
 *  one, since a text cell shows either from either; letters are lowered
 *  unless the case matters. */
export function fold(text: string, matchCase: boolean): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    if (c === '\u00a0') c = ' ';
    else if (c === '\u2018' || c === '\u2019') c = "'";
    else if (c === '\u201c' || c === '\u201d') c = '"';
    else if (!matchCase) {
      const lower = c.toLowerCase();
      if (lower.length === 1) c = lower;
    }
    out += c;
  }
  return out;
}

/** Every occurrence of `query` in a plain text (a code cell, the source
 *  view, a grid cell), in order, none overlapping. */
export function findInText(text: string, query: string, matchCase: boolean): Match[] {
  const matches: Match[] = [];
  const needle = fold(query, matchCase);
  if (!needle) return matches;
  const hay = fold(text, matchCase);
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
    matches.push({ from: at, to: at + needle.length });
  }
  return matches;
}

/** Every occurrence of `query` in a text cell's document, in order, none
 *  overlapping. What is searched is what can be typed into: every node
 *  with inline content. An inline atom (a formula) is one character no
 *  query can hold, so a match never spans one. */
export function findInDoc(doc: PMNode, query: string, matchCase: boolean): Match[] {
  const matches: Match[] = [];
  const needle = fold(query, matchCase);
  if (!needle || needle.includes(ATOM)) return matches;
  doc.descendants((node, pos) => {
    if (!node.inlineContent) return true;
    // The node's text, and for each child its start in the text and in
    // the document.
    let text = '';
    const starts: { at: number; pos: number }[] = [];
    node.forEach((child, offset) => {
      starts.push({ at: text.length, pos: pos + 1 + offset });
      text += child.isText ? child.text! : ATOM;
    });
    const hay = fold(text, matchCase);
    const docPos = (at: number, end: boolean): number => {
      // The child holding the character before `at` for an end, at `at`
      // for a start.
      const target = end ? at - 1 : at;
      let k = starts.length - 1;
      while (k > 0 && starts[k].at > target) k--;
      return starts[k].pos + (at - starts[k].at);
    };
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      matches.push({ from: docPos(at, false), to: docPos(at + needle.length, true) });
    }
    return false;
  });
  return matches;
}

/** The match a step lands on from a selection, or -1 with none that way
 *  (the bar goes on to the next cell): forward, the first at or after the
 *  caret, or after the match the selection is on; back, the last before
 *  it. */
export function stepFrom(matches: readonly Match[], from: number, to: number, dir: 1 | -1): number {
  if (dir === 1) {
    const pos = matches.some((m) => m.from === from && m.to === to) ? to : from;
    return matches.findIndex((m) => m.from >= pos);
  }
  for (let k = matches.length - 1; k >= 0; k--) if (matches[k].from < from) return k;
  return -1;
}

/** `text` with every match replaced. */
export function replaceInText(text: string, matches: readonly Match[], insert: string): string {
  let out = '';
  let at = 0;
  for (const m of matches) {
    out += text.slice(at, m.from) + insert;
    at = m.to;
  }
  return out + text.slice(at);
}
