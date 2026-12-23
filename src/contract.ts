// The page's twin of python/knuth/contract.py, used with an attached
// folder in a browser tab and with shell paths in the Pyodide app.

import {
  ARTIFACT_MANIFEST,
  isFigureName,
  manifestText,
  parseOwnedFigures,
} from './artifacts.ts';

export interface PathIO {
  /** File text, or null when it does not exist or cannot be read. */
  read(path: string): Promise<string | null>;
  exists(path: string): Promise<boolean>;
  writePng(path: string, svg: string): Promise<boolean>;
  /** Whole-file write, creating parent folders; false on failure. */
  write(path: string, text: string): Promise<boolean>;
  /** Delete one file; a missing file counts as success. */
  remove(path: string): Promise<boolean>;
}

export async function writeContract(
  root: string,
  // A course folder can hold several exercises. With null values, add
  // figures only and leave earlier exercises' drawings and values alone.
  values: Record<string, unknown> | null,
  figures: Record<string, string>,
  io: PathIO,
): Promise<void> {
  const names = Object.keys(figures).sort();
  if (values === null && !names.length) return;
  const collisions = new Set<string>();
  for (const name of names) {
    const key = name.toLocaleLowerCase('en-US');
    if (!isFigureName(name) || collisions.has(key)) {
      throw new Error(`unsafe or colliding figure artifact name: ${JSON.stringify(name)}`);
    }
    collisions.add(key);
  }
  const manifestPath = `${root}/${ARTIFACT_MANIFEST}`;
  const previousText = await io.read(manifestPath);
  // Without a trustworthy record, Knuth owns nothing and deletes nothing.
  const previous = parseOwnedFigures(previousText ?? '{}');
  const pngs: string[] = [];

  if (values !== null && !(await io.write(`${root}/values.json`, JSON.stringify(values, null, 2) + '\n'))) {
    throw new Error('could not write values.json');
  }
  for (const name of names) {
    const svg = `${root}/figs/${name}.svg`;
    const png = `${root}/figs/${name}.png`;
    if (values === null && !previous.names.has(name) && await io.exists(svg)) {
      throw new Error(`A file named figs/${name}.svg already exists.`);
    }
    const exists = await io.exists(png);
    const owned = previous.pngs.has(name);
    // Match contract.py. Unchanged drawings keep the same PNG bytes,
    // even when the notebook moves between Python engines.
    const unchanged = owned && exists && await io.read(svg) === figures[name];
    if (owned || !exists) {
      if (!unchanged && !(await io.writePng(png, figures[name]))) {
        throw new Error(`could not write figs/${name}.png`);
      }
      pngs.push(name);
    }
    if (!(await io.write(svg, figures[name]))) throw new Error(`could not write figs/${name}.svg`);
  }
  const current = new Set(names);
  if (values === null) {
    for (const name of previous.pngs) if (!current.has(name)) pngs.push(name);
    for (const name of previous.names) current.add(name);
  }
  for (const name of previous.names) {
    if (!current.has(name)) await io.remove(`${root}/figs/${name}.svg`);
  }
  for (const name of previous.pngs) {
    if (!current.has(name)) await io.remove(`${root}/figs/${name}.png`);
  }
  // Ownership last: it never claims a file that was not already written.
  if (!(await io.write(manifestPath, manifestText([...current], pngs)))) {
    throw new Error('could not write the artifact manifest');
  }
}
