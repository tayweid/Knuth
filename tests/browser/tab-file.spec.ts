import { expect, test, type Page } from '@playwright/test';

// A browser tab's own file (file-manager.ts, handle mode): the browser lets
// a page write a file on the person's computer only after they allow it, at
// a click. Nothing is written before that; the toast is the click, and the
// pill keeps a Save; allowed, the document autosaves as it does in the app.
//
// The file is one in the origin's private file system, reached the way an
// installed app's launch delivers it (a bare handle on the launch queue),
// with the browser's permission stood in for: `prompt` until asked, and
// forgotten by a reload, as Chrome forgets it.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    class MockWebSocket extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readonly url: string;
      readyState = MockWebSocket.CONNECTING;
      constructor(url: string | URL) {
        super();
        this.url = String(url);
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.dispatchEvent(new Event('open'));
        });
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (msg.type === 'attach') {
          this.reply({ type: 'attached', protocol: msg.protocol, session: msg.session, resumed: false });
          this.reply({ type: 'ready' });
        }
      }
      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.dispatchEvent(new CloseEvent('close'));
      }
      private reply(message: object) {
        window.setTimeout(() => {
          this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
        });
      }
    }
    Object.defineProperty(window, 'WebSocket', { configurable: true, value: MockWebSocket });

    const probe = window as unknown as {
      __write: 'prompt' | 'granted';
      __answer: 'granted' | 'denied';
      __asked: number;
      __launch?: (params: { files: FileSystemHandle[] }) => void;
    };
    probe.__write = 'prompt';
    probe.__answer = 'granted';
    probe.__asked = 0;
    const proto = FileSystemFileHandle.prototype;
    const createWritable = proto.createWritable;
    proto.queryPermission = async () => probe.__write;
    proto.requestPermission = async () => {
      probe.__asked += 1;
      if (probe.__answer === 'granted') probe.__write = 'granted';
      return probe.__answer;
    };
    proto.createWritable = function (...args) {
      if (probe.__write !== 'granted') return Promise.reject(new DOMException('not allowed', 'NotAllowedError'));
      return createWritable.apply(this, args);
    };
    Object.defineProperty(window, 'launchQueue', {
      configurable: true,
      value: { setConsumer: (consumer: (params: { files: FileSystemHandle[] }) => void) => (probe.__launch = consumer) },
    });
  });
});

test('an attached folder gets a matching PNG and SVG, then removes both together', async ({ page }) => {
  await page.goto('/');
  const saved = await page.evaluate(async () => {
    const { FileManager } = await import('/src/file-manager.ts');
    const root = await navigator.storage.getDirectory();
    (window as unknown as { __write: string }).__write = 'granted';
    const manager = new FileManager({ message: (text: string) => { throw new Error(text); } });
    manager.dir = root;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40">' +
      '<rect width="40" height="40" fill="red"/></svg>';
    await manager.writeArtifacts({}, { chart: svg });
    const dir = await root.getDirectoryHandle('figs');
    const source = await (await dir.getFileHandle('chart.svg')).getFile();
    const file = await (await dir.getFileHandle('chart.png')).getFile();
    const image = await createImageBitmap(file);
    const ctx = new OffscreenCanvas(2, 1).getContext('2d')!;
    ctx.drawImage(image, 0, 0, 2, 1);
    const result = {
      svg: await source.text() === svg,
      size: [image.width, image.height],
      pixels: [...ctx.getImageData(0, 0, 2, 1).data],
    };
    image.close();
    await manager.writeArtifacts({}, {});
    const remaining = [];
    for await (const entry of dir.values()) remaining.push(entry.name);
    return { ...result, remaining };
  });
  expect(saved).toEqual({ svg: true, size: [1600, 800], pixels: [255, 0, 0, 255, 0, 0, 0, 0], remaining: [] });
});

async function launch(page: Page, name: string, text: string) {
  await page.goto('/');
  await expect(page.locator('#kernel-status')).toHaveText('Python');
  await page.evaluate(
    async ({ name, text }) => {
      const probe = window as unknown as { __write: string; __launch: (params: { files: FileSystemHandle[] }) => void };
      const root = await navigator.storage.getDirectory();
      const file = await root.getFileHandle(name, { create: true });
      probe.__write = 'granted';
      const writable = await file.createWritable();
      await writable.write(text);
      await writable.close();
      probe.__write = 'prompt';
      probe.__launch({ files: [file] });
    },
    { name, text },
  );
  await expect(page.locator('#file-name')).toHaveText(name);
}

function onDisk(page: Page, name: string) {
  return page.evaluate(async (name) => {
    // A write lands by swapping the file in: read again past the swap.
    for (let attempt = 0; ; attempt++) {
      try {
        const root = await navigator.storage.getDirectory();
        return await (await (await root.getFileHandle(name)).getFile()).text();
      } catch (error) {
        if (attempt >= 20) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }, name);
}

async function type(page: Page, text: string) {
  await page.locator('.cm-content').first().click();
  await page.keyboard.press('End'); // the file is one line
  await page.keyboard.type(text);
}

test('a file opened in a tab is written only once the person allows it, then autosaves', async ({ page }) => {
  await launch(page, 'notes.txt', 'one');

  // The offer is there before any edit, and stays.
  const toast = page.locator('#toast');
  await expect(toast).toContainText('Allow Knuth to save your changes to notes.txt');
  await expect(page.locator('#doc-save')).toBeVisible();

  await type(page, 'two');
  await page.waitForTimeout(2000); // past the autosave's 1.2 s
  expect(await onDisk(page, 'notes.txt'), 'nothing is written without the grant').toBe('one');
  expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked), 'and the browser is never asked under the typing').toBe(0);
  await expect(page.locator('#doc-pod')).toHaveClass(/doc-unsaved/);

  await toast.getByRole('button', { name: 'Allow' }).click();
  await expect.poll(() => onDisk(page, 'notes.txt')).toBe('onetwo');
  await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
  await expect(page.locator('#doc-save')).toBeHidden();

  // From here it is the app's autosave: no click, no question.
  await type(page, ' three');
  await expect.poll(() => onDisk(page, 'notes.txt')).toBe('onetwo three');
  expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(1);
});

test('a refusal leaves the Save in the pill, which asks again', async ({ page }) => {
  await launch(page, 'refused.txt', 'one');
  await page.evaluate(() => ((window as unknown as { __answer: string }).__answer = 'denied'));
  await page.locator('#toast').getByRole('button', { name: 'Allow' }).click();
  await expect(page.locator('#toast')).toContainText('refused.txt is not being saved');
  await type(page, 'two');
  await page.waitForTimeout(1600);
  expect(await onDisk(page, 'refused.txt')).toBe('one');

  await page.evaluate(() => ((window as unknown as { __answer: string }).__answer = 'granted'));
  await page.locator('#doc-save').click();
  await expect.poll(() => onDisk(page, 'refused.txt')).toBe('onetwo');
  await expect(page.locator('#doc-save')).toBeHidden();
});

test('a reloaded tab keeps its file and asks once more before writing to it', async ({ page }) => {
  await launch(page, 'reload.txt', 'one');
  await page.locator('#toast').getByRole('button', { name: 'Allow' }).click();
  await type(page, 'two');
  await expect.poll(() => onDisk(page, 'reload.txt')).toBe('onetwo');

  await page.reload(); // the stand-in forgets the grant, as Chrome does
  await expect(page.locator('#file-name')).toHaveText('reload.txt');
  await expect(page.locator('#toast')).toContainText('Allow Knuth to save your changes to reload.txt');
  await type(page, ' three');
  await page.waitForTimeout(1600);
  expect(await onDisk(page, 'reload.txt')).toBe('onetwo');

  // ⌘S is a gesture too.
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => onDisk(page, 'reload.txt')).toBe('onetwo three');
  await expect(page.locator('#doc-pod')).toHaveClass(/doc-saved/);
});
