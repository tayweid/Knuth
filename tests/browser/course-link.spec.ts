import { expect, test, type Page } from '@playwright/test';

const course = 'https://econ-0150.tayweid.io';
const link = (url: string) => '/?python=browser&url=' + encodeURIComponent(url);
const exercise = link(course + '/parts/Exercise%201.py');

// Use Chromium's own file handles and writable streams. Only the native
// picker is a stand-in. Fail the test if it opens without a user gesture.
async function picker(page: Page) {
  await page.addInitScript(() => {
    window.showDirectoryPicker = async (options) => {
      if (!navigator.userActivation.isActive) throw new Error('missing gesture');
      if (options?.mode !== 'readwrite') throw new Error('missing write access');
      sessionStorage.setItem('picked', 'yes');
      if (sessionStorage.getItem('cancel')) throw new DOMException('Cancelled', 'AbortError');
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle('Lab', { create: true });
    };
    window.showSaveFilePicker = async () => { throw new Error('unexpected single-file picker'); };
  });
}

async function disk(page: Page, name: string) {
  return page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle('Lab');
    return (await (await folder.getFileHandle(name)).getFile()).text();
  }, name);
}

async function saveFolder(page: Page) {
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
  await expect(page.locator('#doc-folder')).toHaveText('Lab');
}

async function skipFolder(page: Page) {
  await page.getByRole('button', { name: 'Continue without saving' }).click();
}

async function edit(page: Page, text: string) {
  await page.locator('.cm-content').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(text);
}

test.describe('course links', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/kernel/pyodide-kernel.ts*', route => route.fulfill({
      contentType: 'text/javascript',
      body: `export class PyodideKernel {
        constructor(status) { this.isReady = true; status('ready'); }
        async namespace() { return []; }
        async restart() {}
        async complete() { return null; }
        async run() { return { ok: true, result: '42', traceback: null }; }
        close() {}
      }`,
    }));
    await page.route(course + '/**', route => route.fulfill({ body: '# %%\nx = 42\n', headers: { 'Access-Control-Allow-Origin': '*' } }));
    await picker(page);
  });

  test('offer a folder at open, save untouched, then autosave edits across a reload', async ({ page }) => {
    await page.goto(exercise);
    await expect(page.getByRole('dialog')).toContainText('Exercise 1.py');
    expect(await page.evaluate(() => sessionStorage.getItem('picked'))).toBeNull();
    await saveFolder(page);
    expect(await disk(page, 'Exercise 1.py')).toBe('# %%\nx = 42\n');
    await edit(page, '1');
    await expect.poll(() => disk(page, 'Exercise 1.py')).toContain('x = 421');
    await page.reload();
    await expect(page.locator('#doc-folder')).toHaveText('Lab');
    await expect(page.getByRole('dialog')).toBeHidden();
    await edit(page, '2');
    await expect.poll(() => disk(page, 'Exercise 1.py')).toContain('x = 4212');
  });

  test('a second visit never overwrites the previous copy', async ({ page }) => {
    await page.goto(exercise);
    await saveFolder(page);
    await edit(page, '9');
    await expect.poll(() => disk(page, 'Exercise 1.py')).toContain('x = 429');
    await page.goto(exercise);
    await saveFolder(page);
    await expect(page.locator('#file-name')).toHaveText('Exercise 1 (2).py');
    expect(await disk(page, 'Exercise 1 (2).py')).toContain('x = 42\n');
    expect(await disk(page, 'Exercise 1.py')).toContain('x = 429');
    await page.goto(exercise);
    await skipFolder(page);
    await page.reload();
    await expect(page.locator('#doc-folder')).toBeHidden();
    await edit(page, '7');
    await page.waitForTimeout(1500);
    expect(await disk(page, 'Exercise 1.py')).toContain('x = 429');
  });

  test('cancel the picker, continue unsaved, and choose a folder later', async ({ page }) => {
    await page.goto(exercise);
    await page.evaluate(() => sessionStorage.setItem('cancel', 'yes'));
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await skipFolder(page);
    await edit(page, '12');
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-unsaved/);
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.locator('#toast')).toBeHidden();
    await page.evaluate(() => sessionStorage.removeItem('cancel'));
    await page.locator('#doc-save').click();
    await expect(page.locator('#doc-folder')).toHaveText('Lab');
    expect(await disk(page, 'Exercise 1.py')).toContain('x = 4212');
  });

  test('a failed first write leaves a visible error and permits retry', async ({ page }) => {
    await page.addInitScript(() => {
      const prototype = FileSystemFileHandle.prototype;
      const write = prototype.createWritable;
      prototype.createWritable = async () => {
        prototype.createWritable = write;
        throw new DOMException('No space left', 'QuotaExceededError');
      };
    });
    await page.goto(exercise);
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('dialog')).toContainText('No space left');
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-unsaved/);
    await saveFolder(page);
    expect(await disk(page, await page.locator('#file-name').innerText())).toContain('x = 42');
  });

  test('narrow screens allow skipping the folder, editing Markdown and saving later', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 530 });
    await page.route(course + '/notes.py', route => route.fulfill({
      body: '# %% [markdown]\n# Lesson\n', headers: { 'Access-Control-Allow-Origin': '*' },
    }));
    await page.goto(link(course + '/notes.py'));
    await expect(page.getByRole('dialog')).toBeInViewport({ ratio: 1 });
    await skipFolder(page);
    const notes = page.locator('.ProseMirror').first();
    await notes.click();
    await page.keyboard.type('hello');
    await expect(notes).toBeFocused();
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
    expect(await disk(page, 'notes.py')).toContain('hello');
  });

  test('unsupported browsers offer download and explain the limitation', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }));
    await page.goto(exercise);
    await expect(page.getByRole('dialog')).toContainText('Chrome');
    const download = page.waitForEvent('download');
    await page.getByRole('dialog').getByRole('button', { name: 'Download' }).click();
    expect((await download).suggestedFilename()).toBe('Exercise 1.py');
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-unsaved/);
  });

  test('untrusted origins, encoded separators and missing files fail visibly', async ({ page }) => {
    for (const url of [course + '.example.org/a.py', course + '/a%2Fb.py', course + '/a.html']) {
      await page.goto(link(url));
      await expect(page.locator('#toast')).toContainText('Could not open');
    }
    await page.route(course + '/missing.py', route => route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }));
    await page.goto(link(course + '/missing.py'));
    await expect(page.locator('#toast')).toContainText('404');
  });
});

test('real browser Python runs an ECON 0150 CSV read and saves a linked notebook with metadata', async ({ page }) => {
  test.skip(process.env.KNUTH_TEST_PYODIDE !== '1', 'Needs the runtime and the public course data');
  test.setTimeout(180_000);
  await picker(page);
  const source = "import pandas as pd\nimport matplotlib.pyplot as plt\nfile_path = 'https://econ-0150.tayweid.io/data/'\nshops = pd.read_csv(file_path + 'Coffee_Shops.csv')\nplt.plot([1, 2])\nlen(shops) > 0";
  const notebook = { nbformat: 4, nbformat_minor: 5, metadata: { course: 'intro' }, cells: [
    { id: 'one', cell_type: 'code', source, metadata: {}, outputs: [], execution_count: null },
  ] };
  await page.route(course + '/lesson.ipynb', route => route.fulfill({ json: notebook, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.goto(link(course + '/lesson.ipynb'));
  await expect(page.locator('body')).not.toHaveAttribute('inert', '', { timeout: 90000 });
  await expect(page.locator('#file-name')).toHaveText('lesson.ipynb');
  await saveFolder(page);
  await page.locator('.cm-content').first().click();
  await page.keyboard.press('ControlOrMeta+Enter');
  const result = page.locator('.cell pre').first();
  await expect(result).toContainText(/True|Traceback/, { timeout: 75000 });
  expect(await result.innerText()).toContain('True');
  await edit(page, ' # mine');

  await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
  const saved = JSON.parse(await disk(page, 'lesson.ipynb'));
  expect(saved.metadata.course).toBe('intro');
  expect(JSON.stringify(saved.cells[0].source)).toContain('# mine');
  expect(JSON.stringify(saved.cells[0].outputs)).toContain('True');
  expect(JSON.stringify(saved.cells[0].outputs)).toContain('image/svg+xml');
  await expect.poll(() => page.evaluate(async () => {
    const lab = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lab');
    const figs = await lab.getDirectoryHandle('figs').catch(() => null);
    if (!figs) return [];
    const saved = [];
    for await (const name of figs.keys()) {
      const file = await (await figs.getFileHandle(name)).getFile();
      if (name.endsWith('.svg') && (await file.text()).includes('<svg')) saved.push('svg');
      if (name.endsWith('.png') && new Uint8Array(await file.arrayBuffer())[0] === 137) saved.push('png');
    }
    return saved.sort();
  })).toEqual(['png', 'svg']);
  await edit(page, ' again');
  await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
  expect(JSON.stringify(JSON.parse(await disk(page, 'lesson.ipynb')).cells[0].source)).toContain('# mine again');
});

test('browser Python sees CSVs added, replaced and removed between runs, including after reload', async ({ page }) => {
  test.skip(process.env.KNUTH_TEST_PYODIDE !== '1', 'Needs browser Python and pandas');
  test.setTimeout(180_000);
  await picker(page);
  const url = course + '/local.py';
  const body = `# %%
import pandas as pd
import os
print("private.txt" in os.listdir())
pd.read_csv("data.csv").price.sum().item()
`;
  await page.route(url, r => r.fulfill({ body, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.goto(link(url));
  await saveFolder(page);
  const change = (csv: string | null) => page.evaluate(async (csv) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lab');
    if (csv === null) return folder.removeEntry('data.csv');
    for (const name of ['data.csv', 'private.txt']) {
      const file = await folder.getFileHandle(name, { create: true });
      const stream = await file.createWritable();
      await stream.write(csv);
      await stream.close();
    }
  }, csv);
  const run = async (expected: RegExp) => {
    await expect(page.locator('#kernel-status')).toHaveText('Pyodide', { timeout: 60000 });
    await page.locator('.cm-content').first().click();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(page.locator('pre.output').first()).toHaveText(expected, { timeout: 60000 });
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
  };
  await change('price\n10\n20\n');
  await run(/^False\s+30$/);
  await change('price\n20\n40\n');
  await run(/^False\s+60$/);
  await change(null);
  await run(/FileNotFoundError/);
  await page.reload();
  await expect(page.locator('#doc-folder')).toHaveText('Lab');
  await change('price\n70\n10\n');
  await run(/^False\s+80$/);

  // Opening an unrelated file must detach the course folder. Reopening
  // the original file should find its folder again without a new picker.
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const other = await root.getFileHandle('other.py', { create: true });
    const stream = await other.createWritable();
    await stream.write('# %%\nimport os\nprint("other", os.path.isfile("data.csv"))\n');
    await stream.close();
    window.showOpenFilePicker = async () => [other];
  });
  await page.locator('#open-tile').click();
  await expect(page.locator('#file-name')).toHaveText('other.py');
  await run(/^other False$/);
  await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lab');
    window.showOpenFilePicker = async () => [await folder.getFileHandle('local.py')];
  });
  await page.locator('#open-tile').click();
  await expect(page.locator('#doc-folder')).toHaveText('Lab');
  await change('price\n50\n11\n');
  await run(/^False\s+61$/);
  const files = await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lab');
    const names = [];
    for await (const name of folder.keys()) names.push(name);
    return names.sort();
  });
  expect(files).toEqual(['data.csv', 'local.py', 'private.txt']);
});

test('browser Python saves nested outputs, refreshes nested inputs and keeps the notebook safe', async ({ page }) => {
  test.skip(process.env.KNUTH_TEST_PYODIDE !== '1', 'Needs browser Python and pandas');
  test.setTimeout(180_000);
  await picker(page);
  const url = course + '/outputs.py';
  const body = `# %%
import pandas as pd
from pathlib import Path
df = pd.read_csv("inputs/prices.csv")
df.to_csv("results.csv", index=False)
out = Path("reports/week1")
out.mkdir(parents=True, exist_ok=True)
df.to_csv(out / "table.csv", index=False)
(out / "sample.bin").write_bytes(bytes([0, 255, len(df)]))
print(df.price.sum())
# %%
Path("outputs.py").write_text("oops")
# %%
Path("results.csv").unlink()
print("removed in Python")
# %%
Path("results.csv").write_text("from Python")
# %%
Path("partial.csv").write_text("incomplete")
raise ValueError("stopped")
# %%
Path("link.csv").symlink_to("results.csv")
print(Path("results.csv").read_text(), Path("partial.csv").exists())
`;
  await page.route(url, r => r.fulfill({ body, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.goto(link(url));
  await saveFolder(page);
  const input = (csv: string) => page.evaluate(async text => {
    const lab = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lab');
    const folder = await lab.getDirectoryHandle('inputs', { create: true });
    const stream = await (await folder.getFileHandle('prices.csv', { create: true })).createWritable();
    await stream.write(text);
    await stream.close();
  }, csv);
  const run = async (i: number, result: RegExp) => {
    await page.locator('.cm-content').nth(i).click();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(page.locator('pre.output').nth(i)).toHaveText(result, { timeout: 60000 });
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
  };
  for (const [csv, sum] of [['price\n7\n11\n', '18'], ['price\n9\n12\n', '21']]) {
    await input(csv);
    await run(0, new RegExp('^' + sum + '$'));
    expect(await disk(page, 'results.csv')).toEqual(csv);
    const report = await page.evaluate(async () => {
      const lab = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lab');
      const folder = await (await lab.getDirectoryHandle('reports')).getDirectoryHandle('week1');
      const file = async (name: string) => (await folder.getFileHandle(name)).getFile();
      return [(await (await file('table.csv')).text()), [...new Uint8Array(await (await file('sample.bin')).arrayBuffer())]];
    });
    expect(report).toEqual([csv, [0, 255, 2]]);
  }
  await run(1, /Could not save.*outputs\.py/);
  expect(await disk(page, 'outputs.py')).toContain('import pandas');
  await run(2, /removed in Python/);
  expect(await disk(page, 'results.csv')).toEqual('price\n9\n12\n');
  // Simulate another application editing the file between import and save.
  await page.evaluate(() => {
    const prototype = FileSystemFileHandle.prototype;
    const get = prototype.getFile;
    let reads = 0;
    prototype.getFile = async function () {
      if (this.name === 'results.csv' && ++reads === 2) {
        prototype.getFile = get;
        const stream = await this.createWritable();
        await stream.write('external edit');
        await stream.close();
      }
      return get.call(this);
    };
  });
  await run(3, /results\.csv.*changed on disk/);
  expect(await disk(page, 'results.csv')).toBe('external edit');
  await run(4, /ValueError: stopped/);
  await run(5, /external edit False/);
  expect(await page.evaluate(async () => {
    const lab = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lab');
    const names = [];
    for await (const name of lab.keys()) names.push(name);
    return names.sort();
  })).toEqual(['inputs', 'outputs.py', 'reports', 'results.csv']);
});

test('a fresh PWA window reconnects the exact saved notebook and folder from a file launch', async ({ page, context, baseURL }) => {
  test.skip(process.env.KNUTH_TEST_PYODIDE !== '1', 'Needs browser Python');
  test.setTimeout(150_000);
  await picker(page);
  const url = course + '/lab.ipynb';
  const source = 'import csv\nvalue = next(csv.DictReader(open("data.csv")))["price"]\nwith open("result.csv", "w") as out:\n    out.write(value)\nprint(value)';
  const notebook = { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [
    { id: 'one', cell_type: 'code', source, metadata: {}, outputs: [], execution_count: null },
  ] };
  await page.route(url, route => route.fulfill({ json: notebook, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.goto(link(url));
  await expect(page.getByRole('dialog')).toBeVisible({ timeout: 60000 });
  await saveFolder(page);
  await page.close();

  // A new window has no tab snapshot or course URL. Deliver only the
  // notebook handle through the launch queue, just as Chrome does.
  const app = await context.newPage();
  await app.addInitScript(() => {
    window.showDirectoryPicker = async () => { throw new Error('Unexpected folder picker'); };
    const root = navigator.storage.getDirectory();
    Object.defineProperty(window, 'launchQueue', { value: {
      async setConsumer(consume: (params: { files: FileSystemFileHandle[] }) => void) {
        const lab = await (await root).getDirectoryHandle('Lab');
        const csv = await lab.getFileHandle('data.csv', { create: true });
        const stream = await csv.createWritable();
        await stream.write('price\n76\n');
        await stream.close();
        consume({ files: [await lab.getFileHandle('lab.ipynb')] });
      },
    } });
  });
  await app.goto(baseURL + '/?python=browser');
  await expect(app.locator('#file-name')).toHaveText('lab.ipynb', { timeout: 60000 });
  await expect(app.locator('#doc-folder')).toHaveText('Lab');
  await expect(app.getByRole('dialog')).toHaveCount(0);
  await app.locator('.cm-content').first().click();
  await app.keyboard.press('ControlOrMeta+Enter');
  await expect(app.locator('pre.output').first()).toHaveText('76');
  await expect(app.locator('#doc-pod')).toHaveClass(/doc-saved/);
  expect(await disk(app, 'result.csv')).toBe('76');
  expect(JSON.stringify(JSON.parse(await disk(app, 'lab.ipynb')).cells[0].outputs)).toContain('76');

  // Chrome can keep the handle but require a click to renew the grant.
  await app.addInitScript(() => {
    let allowed = false;
    FileSystemDirectoryHandle.prototype.queryPermission = async () => allowed ? 'granted' : 'prompt';
    FileSystemDirectoryHandle.prototype.requestPermission = async () => {
      allowed = navigator.userActivation.isActive;
      return allowed ? 'granted' : 'denied';
    };
  });
  await app.goto('about:blank');
  await app.goto(baseURL + '/?python=browser');
  await expect(app.locator('#kernel-status')).toHaveText('Pyodide', { timeout: 60000 });
  await app.locator('#toast').getByRole('button', { name: 'Allow' }).click();
  await expect(app.locator('#doc-save')).toBeHidden();
  await expect(app.locator('#doc-folder')).toHaveText('Lab');
});
