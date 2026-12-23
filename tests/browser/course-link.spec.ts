import { expect, test, type Page } from '@playwright/test';

const course = 'https://econ-0150.tayweid.io';
const link = (url: string) => '/?python=browser&url=' + encodeURIComponent(url);
const exercise = link(course + '/parts/Exercise%201.py');

// Use Chromium's own file handles and writable streams. Only the native
// picker is a stand-in. Fail the test if it opens without a user gesture.
async function picker(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async ({ suggestedName }) => {
      if (!navigator.userActivation.isActive) throw new Error('missing gesture');
      sessionStorage.setItem('suggested', suggestedName);
      if (sessionStorage.getItem('cancel')) throw new DOMException('Cancelled', 'AbortError');
      const root = await navigator.storage.getDirectory();
      return root.getFileHandle('My ' + suggestedName, { create: true });
    } });
    window.showDirectoryPicker = async () => { throw new Error('unexpected directory prompt'); };
  });
}

async function disk(page: Page, name: string) {
  return page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    return (await (await root.getFileHandle(name)).getFile()).text();
  }, name);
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

  test('first edit offers a copy, cancellation keeps edits, then Save and autosave use one local file', async ({ page }) => {
    await page.goto(exercise);
    await expect(page.locator('#file-name')).toHaveText('Exercise 1.py');
    const toast = page.locator('#toast');
    await expect(toast).toBeHidden();
    await page.locator('.cm-content').first().click();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(page.locator('.cell pre').first()).toContainText('42');
    await expect(toast).toBeHidden();
    await edit(page, '1');
    await expect(toast).toContainText('Save a copy');
    expect(await page.evaluate(() => sessionStorage.getItem('suggested'))).toBeNull();
    await page.evaluate(() => sessionStorage.setItem('cancel', 'yes'));
    await toast.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-unsaved/);
    await page.evaluate(() => sessionStorage.removeItem('cancel'));
    await edit(page, '2');
    await expect(toast.getByRole('button', { name: 'Save' })).toBeHidden();
    await page.locator('#doc-save').click();
    await expect(page.locator('#file-name')).toHaveText('My Exercise 1.py');
    expect(await disk(page, 'My Exercise 1.py')).toContain('x = 4212');
    await edit(page, '3');
    await expect.poll(() => disk(page, 'My Exercise 1.py')).toContain('x = 42123');
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
    await page.reload();
    await expect(page.locator('#file-name')).toHaveText('My Exercise 1.py');
    await expect(page.locator('.cm-content').first()).toContainText('42123');
    await edit(page, '4');
    await expect.poll(() => disk(page, 'My Exercise 1.py')).toContain('x = 421234');
  });

  test('a fresh link never attaches the last local file, even on reload with the same name', async ({ page }) => {
    await page.goto(exercise);
    await expect(page.locator('#file-name')).toHaveText('Exercise 1.py');
    await page.locator('#doc-save').click();
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
    await page.goto(link(course + '/My%20Exercise%201.py'));
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-unsaved/);
    await page.reload();
    await edit(page, '9');
    await page.getByRole('button', { name: 'Later' }).click();
    await edit(page, '8');
    await expect(page.locator('#toast')).toBeHidden();
    await page.waitForTimeout(1550);
    expect(await disk(page, 'My Exercise 1.py')).toBe('# %%\nx = 42\n');
  });

  test('a failed first write keeps the edited copy available to retry', async ({ page }) => {
    await page.addInitScript(() => {
      const prototype = FileSystemFileHandle.prototype;
      const write = prototype.createWritable;
      prototype.createWritable = async () => {
        prototype.createWritable = write;
        throw new DOMException('No space left', 'QuotaExceededError');
      };
    });
    await page.goto(exercise);
    await edit(page, '7');
    await page.locator('#toast').getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('#toast')).toContainText('No space left');
    await expect(page.locator('#file-name')).toHaveText('Exercise 1.py');
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-unsaved/);
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
    expect(await disk(page, 'My Exercise 1.py')).toContain('x = 427');
  });

  test('editing Markdown on a narrow screen offers Save without stealing focus', async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 600 });
    await page.route(course + '/notes.py', route => route.fulfill({
      body: '# %% [markdown]\n# Lesson\n', headers: { 'Access-Control-Allow-Origin': '*' },
    }));
    await page.goto(link(course + '/notes.py'));
    const notes = page.locator('.ProseMirror').first();
    await notes.click();
    await page.keyboard.type('hello');
    await expect(notes).toBeFocused();
    await expect(page.locator('#toast')).toContainText('Save a copy');
    await expect(page.locator('#toast button').last()).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
    expect(await disk(page, 'My notes.py')).toContain('hello');
  });

  test('unsupported browsers offer an explicit download', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }));
    await page.goto(exercise);
    await edit(page, '1');
    const download = page.waitForEvent('download');
    await page.locator('#toast').getByRole('button', { name: 'Download' }).click();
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
  await page.locator('.cm-content').first().click();
  await page.keyboard.press('ControlOrMeta+Enter');
  const result = page.locator('.cell pre').first();
  await expect(result).toContainText(/True|Traceback/, { timeout: 75000 });
  expect(await result.innerText()).toContain('True');
  await edit(page, ' # mine');
  await page.locator('#toast').getByRole('button', { name: 'Save' }).click({ timeout: 5000 });
  await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
  const saved = JSON.parse(await disk(page, 'My lesson.ipynb'));
  expect(saved.metadata.course).toBe('intro');
  expect(JSON.stringify(saved.cells[0].source)).toContain('# mine');
  expect(JSON.stringify(saved.cells[0].outputs)).toContain('True');
  expect(JSON.stringify(saved.cells[0].outputs)).toContain('image/svg+xml');
  await edit(page, ' again');
  await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
  expect(JSON.stringify(JSON.parse(await disk(page, 'My lesson.ipynb')).cells[0].source)).toContain('# mine again');
});
