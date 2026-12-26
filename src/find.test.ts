// Find and replace: where a text occurs in a code cell and in a text
// cell, and where a step lands.
// Run: node --import tsx src/find.test.ts
import { findInDoc, findInText, fold, replaceInText, stepFrom } from './find.ts';
import { mdToDoc } from './prose/md-parser.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`  ${ok ? 'ok ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`);
  if (!ok) failures++;
}

{
  const code = 'total = 0\nfor Total in totals:\n    total += Total\n';
  const found = (query: string, matchCase = false) => findInText(code, query, matchCase).map((m) => code.slice(m.from, m.to));
  check('every occurrence, any case', found('total').join('|') === 'total|Total|total|total|Total', found('total').join('|'));
  check('match case', found('Total', true).join('|') === 'Total|Total', found('Total', true).join('|'));
  check('nothing for an empty query', findInText(code, '', false).length === 0);
  check('nothing for a text not there', found('sum').length === 0);
  check('matches do not overlap', findInText('aaaa', 'aa', false).length === 2);
  check('folding keeps the length', fold('“A”\u00a0’', false) === '"a" \'');
  const m = findInText(code, 'total', false);
  check('all replaced', replaceInText(code, m, 'n') === 'n = 0\nfor n in ns:\n    n += n\n', replaceInText(code, m, 'n'));
  check('replaced with nothing', replaceInText('a-b-c', findInText('a-b-c', '-', false), '') === 'abc');
}

{
  // Where a step lands: the selection is a caret or a match.
  const m = findInText('ab ab ab', 'ab', false);
  check('forward from a caret: the match at or after it', stepFrom(m, 0, 0, 1) === 0 && stepFrom(m, 1, 1, 1) === 1);
  check('forward from a match: the one after it', stepFrom(m, 0, 2, 1) === 1);
  check('back: the last before the caret', stepFrom(m, 3, 3, -1) === 0 && stepFrom(m, 3, 5, -1) === 0);
  check('none that way', stepFrom(m, 6, 8, 1) === -1 && stepFrom(m, 0, 2, -1) === -1 && stepFrom([], 0, 0, 1) === -1);
}

{
  // A text cell: across marks, never across a formula.
  const doc = mdToDoc('The cat sat. A **Ca**t, a cat.\n\n## Cats\n\n- one cat\n- co$y$de and $cat$\n').doc;
  const found = (query: string, matchCase = false) => findInDoc(doc, query, matchCase).map((m) => doc.textBetween(m.from, m.to));
  check('every occurrence in a text cell', found('cat').join('|') === 'cat|Cat|cat|Cat|cat', found('cat').join('|'));
  check('a match runs across a mark boundary', found('Cat', true).join('|') === 'Cat|Cat', found('Cat', true).join('|'));
  check('a formula is not text', found('code').length === 0 && found('y').length === 0, found('y').join('|'));
  const m = findInDoc(doc, 'cat', false);
  check('in document order', m.every((x, i) => i === 0 || x.from >= m[i - 1].to));
}

if (failures) {
  console.error(`${failures} failed`);
  process.exit(1);
}
console.log('find: all passed');
