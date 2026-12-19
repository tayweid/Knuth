// Safe names and ownership metadata for generated project artifacts — the
// TypeScript twin of python/knuth/artifacts.py, used when the app (rather
// than knuth run) materializes the folder contract. The two must agree:
// artifacts.test.ts mirrors test_artifacts.py's cases so a divergence — a
// Windows-reserved name accepted, a manifest read differently — fails a
// test instead of deleting the wrong file.

export const ARTIFACT_MANIFEST = '.knuth-artifacts.json';
export const MANIFEST_VERSION = 1;
export const MAX_FIGURE_NAME_BYTES = 128;
const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
]);

/** Whether a Python binding is one portable SVG filename component. */
export function isSafeFigureName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.startsWith('_') &&
    /^\p{ID_Start}\p{ID_Continue}*$/u.test(name) &&
    name === name.normalize('NFC') &&
    new TextEncoder().encode(name).byteLength <= MAX_FIGURE_NAME_BYTES &&
    !WINDOWS_RESERVED_NAMES.has(name.toUpperCase())
  );
}

/** A figure no variable holds, named for its drawing by the engine
 *  (artifacts.py): "fig-" and eight hex digits of its SVG's SHA-256. */
const UNNAMED = /^fig-[0-9a-f]{8}$/;

export function isUnnamedFigureName(name: string): boolean {
  return UNNAMED.test(name);
}

/** Whether figs/<name>.svg is a file Knuth writes: a figure a variable
 *  names, or an unnamed one's. */
export function isFigureName(name: string): boolean {
  return isUnnamedFigureName(name) || isSafeFigureName(name);
}

/** The figs/<name>.svg paths a document's output lines name, in order,
 *  each once (artifacts.py's figure_refs, over the whole text). */
export function figureRefs(text: string): string[] {
  const refs: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('#->')) continue;
    const ref = line.slice(3).trim();
    const name = /^figs\/([^/\\]+)\.svg$/.exec(ref)?.[1];
    if (name !== undefined && isFigureName(name) && !refs.includes(ref)) refs.push(ref);
  }
  return refs;
}

/** The unnamed figures among them, by name: what a contract write is
 *  told the document still shows, so the rest leave the folder. */
export function unnamedFigures(text: string): string[] {
  return figureRefs(text)
    .map((ref) => ref.slice('figs/'.length, -'.svg'.length))
    .filter(isUnnamedFigureName);
}

export function figurePath(name: string): string {
  if (!isFigureName(name)) {
    throw new Error(`unsafe figure artifact name: ${JSON.stringify(name)}`);
  }
  return `figs/${name}.svg`;
}

export function manifestText(names: string[], pngs: string[] = []): string {
  return (
    // Sorted as paths, as artifacts.py does: "fig-…" sorts before "fig".
    JSON.stringify({
      version: MANIFEST_VERSION,
      figures: names.map(figurePath).sort(),
      pngs: pngs.length ? pngs.map((n) => `figs/${n}.png`).sort() : undefined,
    }, null, 2) + '\n'
  );
}

/** Parse only safe current-format paths; malformed manifests own nothing. */
export function parseOwnedFigures(raw: string) {
  const empty = { names: new Set<string>(), pngs: new Set<string>() };
  try {
    const { version, figures, pngs: companions = [] } = JSON.parse(raw);
    if (version !== MANIFEST_VERSION || !Array.isArray(figures) || !Array.isArray(companions)) return empty;
    const names = new Set<string>();
    const pngs = new Set<string>();
    for (const path of figures) {
      if (typeof path !== 'string') return empty;
      const name = path.slice('figs/'.length, -'.svg'.length);
      if (!isFigureName(name) || path !== `figs/${name}.svg`) return empty;
      names.add(name);
    }
    for (const path of companions) {
      if (typeof path !== 'string') return empty;
      const name = path.slice('figs/'.length, -'.png'.length);
      if (!names.has(name) || path !== `figs/${name}.png`) return empty;
      pngs.add(name);
    }
    return { names, pngs };
  } catch {
    return empty;
  }
}

export function parseOwnedFigureNames(raw: string): Set<string> {
  return parseOwnedFigures(raw).names;
}
