// writeContract over a fake file system: what lands, what is deleted, and
// what is never touched — mirroring test_files.py's contract cases.
import assert from 'node:assert/strict';
import { writeContract, type PathIO } from './contract.ts';
import { ARTIFACT_MANIFEST } from './artifacts.ts';

function fakeFS(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const io: PathIO = {
    read: async (path) => files.get(path) ?? null,
    exists: async (path) => files.has(path),
    writePng: async (path, svg) => {
      files.set(path, 'PNG of ' + svg);
      return true;
    },
    write: async (path, text) => {
      files.set(path, text);
      return true;
    },
    remove: async (path) => {
      files.delete(path);
      return true;
    },
  };
  return { files, io };
}

const root = '/p/paper';

// A folder shared by course copies keeps earlier plots, skips values,
// and leaves files outside Knuth's figure manifest alone.
{
  const { files, io } = fakeFS({ [`${root}/figs/mine.svg`]: 'my drawing' });
  await writeContract(root, null, {}, io);
  assert.equal(files.size, 1);
  await writeContract(root, null, { first: 'plot one' }, io);
  await writeContract(root, null, { second: 'plot two' }, io);
  await writeContract(root, null, { second: 'changed' }, io);
  assert.equal(files.has(`${root}/values.json`), false);
  assert.equal(files.get(`${root}/figs/first.svg`), 'plot one');
  assert.equal(files.get(`${root}/figs/first.png`), 'PNG of plot one');
  assert.equal(files.get(`${root}/figs/second.png`), 'PNG of changed');
  assert.deepEqual(JSON.parse(files.get(`${root}/${ARTIFACT_MANIFEST}`)!).pngs, ['figs/first.png', 'figs/second.png']);
  await assert.rejects(writeContract(root, null, { mine: 'plot' }, io), /already exists/);
  assert.equal(files.get(`${root}/figs/mine.svg`), 'my drawing');
}

// First write: values, figures, and the manifest that owns them.
{
  const { files, io } = fakeFS({ [`${root}/figs/theirs.svg`]: '<svg/>' });
  await writeContract(root, { a: 1 }, { mine: '<svg>1</svg>' }, io);
  assert.equal(files.get(`${root}/values.json`), '{\n  "a": 1\n}\n');
  assert.equal(files.get(`${root}/figs/mine.svg`), '<svg>1</svg>');
  assert.equal(files.get(`${root}/figs/mine.png`), 'PNG of <svg>1</svg>');
  assert.ok(files.get(`${root}/${ARTIFACT_MANIFEST}`)!.includes('figs/mine.png'));
  assert.ok(files.get(`${root}/${ARTIFACT_MANIFEST}`)!.includes('figs/mine.svg'));

  // A failed PNG refresh leaves the old pair in place, ready to retry.
  const failed = { ...io, writePng: async () => false };
  await assert.rejects(writeContract(root, {}, { mine: '<svg>2</svg>' }, failed), /mine.png/);
  assert.equal(files.get(`${root}/figs/mine.svg`), '<svg>1</svg>');
  await writeContract(root, {}, { mine: '<svg>2</svg>' }, io);
  assert.equal(files.get(`${root}/figs/mine.png`), 'PNG of <svg>2</svg>');

  // Second write: ours and now stale is removed; theirs was never ours.
  await writeContract(root, {}, { other: '<svg>2</svg>' }, io);
  assert.equal(files.has(`${root}/figs/mine.svg`), false);
  assert.equal(files.has(`${root}/figs/mine.png`), false);
  assert.equal(files.has(`${root}/figs/theirs.svg`), true);
  assert.equal(files.get(`${root}/figs/other.svg`), '<svg>2</svg>');
  assert.equal(files.get(`${root}/values.json`), '{}\n');
}

// A version 1 manifest only owns the files it names, even on an upgrade.
{
  const { files, io } = fakeFS({
    [`${root}/${ARTIFACT_MANIFEST}`]: '{"version":1,"figures":["figs/old.svg"]}',
    [`${root}/figs/old.png`]: 'user image',
  });
  await writeContract(root, {}, { old: '<svg/>', fresh: '<svg/>' }, io);
  assert.deepEqual(JSON.parse(files.get(`${root}/${ARTIFACT_MANIFEST}`)!).pngs, ['figs/fresh.png']);
  await writeContract(root, {}, {}, io);
  assert.equal(files.get(`${root}/figs/old.png`), 'user image');
  assert.equal(files.has(`${root}/figs/fresh.png`), false);
}

// A malformed manifest owns nothing: pre-existing SVGs survive.
{
  const { files, io } = fakeFS({
    [`${root}/${ARTIFACT_MANIFEST}`]: '{"version": 99, "figures": ["figs/old.svg"]}',
    [`${root}/figs/old.svg`]: '<svg/>',
  });
  await writeContract(root, {}, {}, io);
  assert.equal(files.has(`${root}/figs/old.svg`), true);
}

// An unsafe name is refused before anything is written.
{
  const { files, io } = fakeFS();
  await assert.rejects(() => writeContract(root, {}, { '../escape': '<svg/>' }, io), /unsafe/);
  assert.equal(files.size, 0);
}

// A failed write surfaces instead of claiming ownership.
{
  const { files, io } = fakeFS();
  const failing: PathIO = { ...io, write: async () => false };
  await assert.rejects(() => writeContract(root, { a: 1 }, {}, failing), /values.json/);
  assert.equal(files.size, 0);
}

console.log('contract.test: all assertions passed');
