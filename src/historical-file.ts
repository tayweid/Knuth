import './frame-guard.ts';
import './styles.css';
import './historical.css';
import { DocumentView } from './document-view.ts';
import { parseDocument, setOutput, setProse, setScratchCode, type Cell, type KnuthDocument } from './format/percent.ts';
import { delimiterFor } from './format/csv.ts';
import { plainGrammarFor } from './plain-file.ts';
import { createSafeSvgImage } from './safe-svg.ts';
import { historicalFile, historicalAsset, versionBar, sourceText, sourceToggle, showBytes } from './historical-window.ts';

function joined(value: unknown): string {
  return typeof value === 'string' ? value : Array.isArray(value) && value.every(v => typeof v === 'string') ? value.join('') : '';
}

// A Jupyter file already contains its cells and outputs. Reading that structure avoids
// invoking Python or converting the source that the Source button displays.
function storedNotebook(text: string) {
  const notebook = JSON.parse(text);
  if (!Array.isArray(notebook?.cells)) throw new Error('This notebook has no cell list.');
  const doc: KnuthDocument = { preamble: [], cells: [], trailingNewline: true };
  const images: HTMLImageElement[][] = [];
  for (const raw of notebook.cells) {
    const kind = raw?.cell_type === 'markdown' ? 'text' : raw?.cell_type === 'code' ? 'program' : 'scratch';
    const cell: Cell = { kind, marker: '', source: [], output: [], trailing: [] };
    const code = joined(raw?.source);
    if (kind === 'text') setProse(cell, code);
    else if (kind === 'scratch') setScratchCode(cell, code);
    else cell.source = code.split('\n');
    const lines: string[] = [];
    const pictures: HTMLImageElement[] = [];
    for (const output of Array.isArray(raw?.outputs) ? raw.outputs : []) {
      if (output?.output_type === 'error') lines.push([output.ename, output.evalue].filter(v => typeof v === 'string').join(': '));
      else lines.push(joined(output?.text) || joined(output?.data?.['text/plain']));
      const svg = joined(output?.data?.['image/svg+xml']);
      if (svg) {
        const img = createSafeSvgImage(svg);
        if (img) pictures.push(img);
      } else {
        const type = ['image/png', 'image/jpeg'].find(type => joined(output?.data?.[type]));
        if (type) {
          const img = document.createElement('img');
          img.alt = 'Saved notebook figure';
          img.src = 'data:' + type + ';base64,' + joined(output.data[type]);
          pictures.push(img);
        }
      }
    }
    setOutput(cell, lines.filter(Boolean).join('\n') || null);
    doc.cells.push(cell);
    images.push(pictures);
  }
  return { doc, images };
}

async function showVersion() {
  const file = await historicalFile();
  const bar = versionBar(file);
  if (typeof file.text !== 'string') return showBytes(file, bar);
  const source = sourceText(file.text);
  document.body.append(source);
  if (/\.svg$/i.test(file.name)) {
    const image = createSafeSvgImage(file.text, file.name);
    if (image) {
      const picture = document.createElement('div');
      picture.className = 'historical-image';
      picture.append(image);
      document.body.append(picture);
      sourceToggle(bar, picture, source, 'Image');
    }
    return;
  }
  const rendered = document.getElementById('layout')!;
  const sheet = document.getElementById('sheet')!;
  const view = new DocumentView(sheet, null, () => {}, undefined, undefined, undefined, async path => {
    const asset = await historicalAsset(path);
    return asset ? new TextDecoder().decode(asset.bytes) : null;
  });
  const notebook = /\.ipynb$/i.test(file.name) ? storedNotebook(file.text) : null;
  const plain = !notebook && !/\.py$/i.test(file.name);
  view.setPlain(plain, plain ? plainGrammarFor(file.name) : null);
  view.setGrid(delimiterFor(file.name));
  view.setDoc(notebook?.doc ?? parseDocument(file.text));
  if (notebook) {
    const boxes = sheet.querySelectorAll<HTMLElement>('.cell-wrap .cell-figures');
    notebook.images.forEach((images, index) => {
      if (images.length && boxes[index]) {
        boxes[index].hidden = false;
        boxes[index].append(...images);
      }
    });
  }
  sourceToggle(bar, rendered, source, 'Document');
}

void showVersion().catch((error: unknown) => {
  const message = document.createElement('p');
  message.id = 'historical-error';
  message.setAttribute('role', 'alert');
  message.textContent = error instanceof Error ? error.message : 'This version could not be opened.';
  const source = document.getElementById('historical-source');
  if (source) {
    source.hidden = false;
    message.id = 'historical-notice';
    message.textContent = 'Showing the recorded source. ' + message.textContent;
    document.getElementById('toolbar')!.append(message);
  } else {
    document.body.append(message);
  }
});
