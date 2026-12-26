import { expect, test } from '@playwright/test';

// Find and replace (src/find-bar.ts): the bar over the cells, the source
// view and the CSV grid. The engine socket is grid.spec.ts's trimmed mock.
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
  });
});

function seed(page: import('@playwright/test').Page, name: string, text: string) {
  return page.addInitScript(
    ({ name, text }) => {
      sessionStorage.setItem('knuth-doc', JSON.stringify({ name, dirty: false, text }));
    },
    { name, text },
  );
}

/** The document as the app would save it (the session stash, written
 *  shortly after every change). */
async function stashedText(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem('knuth-doc') ?? '{}').text);
}

const NOTEBOOK = `# %%
total = 1
print(total)

# %% [markdown]
# The **total** is a Total.

# %%
grand_total = total + 2
`;

const bar = (page: import('@playwright/test').Page) => page.locator('#find');
const count = (page: import('@playwright/test').Page) => page.locator('#find .find-count');

async function openNotebook(page: import('@playwright/test').Page) {
  await seed(page, 'notes.py', NOTEBOOK);
  await page.goto('/');
  await expect(page.locator('#kernel-status')).toHaveText('Python');
  await expect(page.locator('.cell .cm-editor')).toHaveCount(2);
}

test('⌘F finds across code and text cells and steps from cell to cell', async ({ page }) => {
  await openNotebook(page);
  await expect(bar(page)).toBeHidden();

  await page.locator('.cell .cm-content').first().click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ControlOrMeta+f');
  await expect(bar(page)).toBeVisible();
  await expect(page.locator('#find .find-query')).toBeFocused();

  await page.keyboard.type('total');
  // total, total | total, Total | grand_total, total
  await expect(count(page)).toHaveText('1 of 6');
  await expect(page.locator('.find-match, .find-hand')).toHaveCount(6);
  await expect(page.locator('.cell .cm-editor').first().locator('.find-hand')).toHaveText('total');

  // Enter steps; the third match is in the text cell, the fifth in the
  // last code cell; past the last it comes round.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(count(page)).toHaveText('3 of 6');
  await expect(page.locator('.cell.kind-text .find-hand')).toHaveText('total');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(count(page)).toHaveText('5 of 6');
  await expect(page.locator('.cell .cm-editor').nth(1).locator('.find-hand')).toHaveText('total');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(count(page)).toHaveText('1 of 6');
  await page.keyboard.press('Shift+Enter');
  await expect(count(page)).toHaveText('6 of 6');
  // ⌘G steps too, with the focus still in the bar.
  await page.keyboard.press('ControlOrMeta+g');
  await expect(count(page)).toHaveText('1 of 6');
  await expect(page.locator('#find .find-query')).toBeFocused();

  // Match case leaves the text cell's "Total" alone.
  await page.locator('#find .find-case').click();
  await expect(count(page)).toHaveText('1 of 5');

  // Escape closes: no marks left, the caret on the match in hand.
  await page.keyboard.press('Escape');
  await expect(bar(page)).toBeHidden();
  await expect(page.locator('.find-match, .find-hand')).toHaveCount(0);
  await expect(page.locator('.cell .cm-content').first()).toBeFocused();
  await page.keyboard.type('sum');
  await expect.poll(() => stashedText(page)).toContain('sum = 1\nprint(total)');
});

test('on the Mac the bar opens on ⌘F, and Ctrl+F stays the caret\'s key', async ({ page }) => {
  test.skip(process.platform !== 'darwin', 'Ctrl+F is the find key off the Mac');
  await openNotebook(page);
  await page.locator('.cell .cm-content').first().click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('Control+f');
  await expect(bar(page)).toBeHidden();
  // The caret moved one character on: typing lands after the "t".
  await page.keyboard.type('_');
  await expect.poll(() => stashedText(page)).toContain('t_otal = 1');
  await page.keyboard.press('Meta+f');
  await expect(bar(page)).toBeVisible();
});

test('⌘F opens with the selection as the query', async ({ page }) => {
  await openNotebook(page);
  await page.locator('.cell .cm-content').nth(1).click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.locator('#find .find-query')).toHaveValue('grand_total = total + 2');
  await expect(count(page)).toHaveText('1 of 1');
});

test('Replace takes one match and moves on; Replace All is one ⌘Z', async ({ page }) => {
  await openNotebook(page);
  await page.locator('.cell .cm-content').first().click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('total');
  await expect(page.locator('#find .find-replace')).toBeHidden();
  await page.locator('#find .find-toggle').click();
  await page.locator('#find .find-replacement').fill('n');

  // One match, by Enter in the replace field; the next is taken.
  await page.locator('#find .find-replacement').press('Enter');
  await expect(count(page)).toHaveText('1 of 5');
  await expect.poll(() => stashedText(page)).toContain('n = 1\nprint(total)');

  // The rest, in every cell, the text cell's bold kept (an edited last
  // cell ends in its blank separator line, as after any edit).
  await page.locator('#find .find-every').click();
  await expect(count(page)).toHaveText('No results');
  await expect(page.locator('#toast')).toContainText('Replaced 5');
  await expect
    .poll(() => stashedText(page))
    .toBe('# %%\nn = 1\nprint(n)\n\n# %% [markdown]\n# The **n** is a n.\n\n# %%\ngrand_n = n + 2\n\n');

  // One ⌘Z, from the bar, puts all five back and leaves the first.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(count(page)).toHaveText(/of 5|^5$/);
  await expect
    .poll(() => stashedText(page))
    .toBe('# %%\nn = 1\nprint(total)\n\n# %% [markdown]\n# The **total** is a Total.\n\n# %%\ngrand_total = total + 2\n\n');
});

test('the source view is searched as one file', async ({ page }) => {
  await openNotebook(page);
  await page.keyboard.press('ControlOrMeta+Shift+e');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'source');
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('%%');
  await expect(count(page)).toHaveText('1 of 3');
  await page.keyboard.press('Enter');
  await expect(count(page)).toHaveText('2 of 3');
  // Back in the cell view the markers are not text: nothing to find.
  await page.keyboard.press('ControlOrMeta+Shift+e');
  await expect(count(page)).toHaveText('No results');
});

const CSV = 'name,city\nada,London\ngrace,New London\nalan,Wilmslow\n';

test('the grid is searched cell by cell, and Replace All is one undo', async ({ page }) => {
  await seed(page, 'people.csv', CSV);
  await page.goto('/');
  await expect(page.locator('table.grid')).toBeVisible();

  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('london');
  await expect(count(page)).toHaveText('1 of 2');
  await expect(page.locator('table.grid td.find-hand')).toHaveText('London');
  await expect(page.locator('table.grid td.find-match')).toHaveText('New London');
  await page.keyboard.press('Enter');
  await expect(page.locator('table.grid td.find-hand')).toHaveText('New London');

  await page.locator('#find .find-toggle').click();
  await page.locator('#find .find-replacement').fill('Paris');
  await page.locator('#find .find-replacement').press('ControlOrMeta+Enter');
  await expect(count(page)).toHaveText('No results');
  await expect.poll(() => stashedText(page)).toBe('name,city\nada,Paris\ngrace,New Paris\nalan,Wilmslow\n');

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => stashedText(page)).toBe(CSV);
  await expect(count(page)).toHaveText(/2/);
});
