// A preview window receives only the immutable revision selected in the history panel.
// A path is descriptive; there is no filesystem handle or save operation in this page.
export interface HistoricalFile {
  name: string;
  path: string;
  text?: string;
  bytes?: Uint8Array;
  mime?: string;
  time?: string;
  label?: string;
  id: string;
}
interface Asset { bytes: Uint8Array; mime?: string }
type Request = (message: { type: 'trackPreview'; action: 'read' | 'asset'; path?: string }) => Promise<unknown>;
const host = (window as unknown as { claerbout?: { request: Request } }).claerbout;

export async function historicalFile(): Promise<HistoricalFile> {
  const result = await host?.request({ type: 'trackPreview', action: 'read' }) as HistoricalFile | undefined;
  if (!result?.name || (typeof result.text !== 'string' && !result.bytes)) throw new Error('This version could not be opened.');
  return result;
}

const resources = new Map<string, Promise<Asset | null>>();
export function historicalAsset(path: string): Promise<Asset | null> {
  if (!path || /[\\:\u0000]/.test(path) || path.split('/').some((part) => !part || part === '..')) return Promise.resolve(null);
  let result = resources.get(path);
  if (!result) {
    result = Promise.resolve(host?.request({ type: 'trackPreview', action: 'asset', path })).then(blob => {
      const asset = blob as Asset | null;
      return asset?.bytes ? asset : null;
    });
    resources.set(path, result);
  }
  return result;
}

export function versionBar(file: HistoricalFile): HTMLElement {
  document.documentElement.classList.add('track-preview');
  document.title = file.name + ' — Read-only version';
  const bar = document.getElementById('toolbar')!;
  const name = document.createElement('strong');
  name.textContent = file.name;
  name.title = file.path;
  const timestamp = file.time ? new Date(file.time) : null;
  const info = document.createElement('span');
  info.textContent = ['Read-only version', timestamp && !Number.isNaN(timestamp.valueOf()) ? timestamp.toLocaleString() : file.id.slice(0, 8)].filter(Boolean).join(' · ');
  info.title = file.label || info.textContent;
  bar.replaceChildren(name, info);
  return bar;
}

/** Exact source is available even if a renderer cannot interpret this version. */
export function sourceText(text: string): HTMLPreElement {
  const source = document.createElement('pre');
  source.id = 'historical-source';
  source.tabIndex = 0;
  source.setAttribute('aria-label', 'Historical file source');
  source.textContent = text;
  return source;
}

export function sourceToggle(bar: HTMLElement, rendered: HTMLElement, source: HTMLElement, viewName: string) {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'historical-source-toggle';
  button.textContent = 'Source';
  button.setAttribute('aria-pressed', 'false');
  source.hidden = true;
  button.onclick = () => {
    source.hidden = !source.hidden;
    rendered.hidden = !source.hidden;
    button.textContent = source.hidden ? 'Source' : viewName;
    button.setAttribute('aria-pressed', String(!source.hidden));
    if (!source.hidden) source.focus();
  };
  bar.append(button);
}

export function showBytes(file: HistoricalFile, bar: HTMLElement) {
  const bytes = file.bytes!;
  if (/^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(file.mime || '')) {
    const pane = document.createElement('div');
    pane.className = 'historical-image';
    const image = document.createElement('img');
    image.alt = file.name;
    image.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: file.mime }));
    pane.append(image);
    document.body.append(pane);
    return;
  }
  const output = sourceText('');
  output.setAttribute('aria-label', 'Historical file bytes');
  const back = document.createElement('button'), next = document.createElement('button');
  back.textContent = 'Previous bytes';
  next.textContent = 'Next bytes';
  const count = document.createElement('span');
  const chunk = 1024;
  let start = 0;
  function show() {
    const end = Math.min(bytes.length, start + chunk);
    const lines: string[] = [];
    for (let at = start; at < end; at += 16) {
      lines.push(at.toString(16).padStart(8, '0') + '  ' + Array.from(bytes.subarray(at, Math.min(at + 16, end)), b => b.toString(16).padStart(2, '0')).join(' '));
    }
    output.textContent = lines.join('\n');
    count.textContent = bytes.length ? `Bytes ${start + 1}–${end} of ${bytes.length}` : 'Empty file';
    back.disabled = start === 0;
    next.disabled = end === bytes.length;
  }
  back.onclick = () => { start -= chunk; show(); };
  next.onclick = () => { start += chunk; show(); };
  bar.append(count, back, next);
  document.body.append(output);
  show();
}
