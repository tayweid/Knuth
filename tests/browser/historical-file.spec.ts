import { test, expect, type Page } from '@playwright/test';

async function historical(page: Page, name: string, text: string) {
  await page.addInitScript(({ name, text }) => {
    Object.defineProperty(window, 'claerbout', {value: {
      request: async (m: { type: string; action: string; path?: string }) => {
        if (m.type !== 'trackPreview') throw new Error('Unexpected document shell request');
        if (m.action === 'read') return { id: 'abcd1234', name, path: 'notes/' + name, text };
        if (m.path === 'figs/chart.svg') return {bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="20"><rect width="50" height="20"/></svg>'), mime:'image/svg+xml'};
        return null;
      },
    }});
    class UnexpectedKernel { constructor() { throw Error('Historical notebook tried to start a kernel'); } }
    Object.defineProperty(window, 'WebSocket', {value: UnexpectedKernel});
  }, {name, text});
  await page.goto('/historical.html?trackPreview=1');
  await expect(page.locator('html')).toHaveClass(/track-preview/);
}

test('a saved notebook renders selectable cells, output and historical figures without a kernel', async ({ page }) => {
  const text = '# %%\nanswer = 42\n#-> 42\n#-> figs/chart.svg\n\n# %% [markdown]\n# **Before editing.**\n';
  await historical(page, 'report.py', text);
  const code = page.locator('.cm-content').first();
  await expect(code).toHaveAttribute('contenteditable','false');
  await expect(code).toContainText('answer = 42');
  await expect(page.locator('.cell .output').first()).toHaveText('42');
  await expect(page.locator('.cell-figures img')).toBeVisible();
  await expect(page.locator('.cell .ProseMirror')).toHaveAttribute('contenteditable','false');
  await expect(page.getByRole('button', {name: /Run cell|Insert code/})).toHaveCount(0);
  await code.click();
  await page.keyboard.type('changed');
  await page.keyboard.press('Meta+Enter');
  await expect(code).toContainText('answer = 42');
  await page.getByRole('button',{name:'Source'}).click();
  expect(await page.locator('#historical-source').textContent()).toBe(text);
});

test('a Jupyter version offers its stored rich cells and exact JSON', async ({ page }) => {
  const text = JSON.stringify({nbformat:4, cells:[{cell_type:'markdown',source:['# Old report']},{cell_type:'code',source:'rate',outputs:[{output_type:'execute_result',data:{'text/plain':'0.25'}}]}]}, null, 2);
  await historical(page, 'model.ipynb', text);
  await expect(page.locator('.ProseMirror h1')).toHaveText('Old report');
  await expect(page.locator('.output:visible')).toHaveText('0.25');
  await page.getByRole('button',{name:'Source'}).click();
  expect(await page.locator('#historical-source').textContent()).toBe(text);
});

test('a historical CSV uses the read-only grid', async ({ page }) => {
  await historical(page, 'values.csv', 'name,rate\nfirst,42\n');
  await expect(page.locator('.grid.read-only')).toContainText('42');
  await page.locator('.grid.read-only td').last().dblclick();
  await expect(page.locator('.grid input,.grid textarea')).toHaveCount(0);
});
