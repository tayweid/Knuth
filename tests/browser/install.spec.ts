import { expect, test, type Page } from '@playwright/test';

// Serve the checkout at a non-loopback HTTPS origin to exercise the
// hosted branch without reaching the deployed site or downloading Python.
const site = 'https://knuth.test';

test.beforeEach(async ({ page, baseURL }) => {
  await page.route(site + '/**', async (route) => {
    const path = route.request().url().slice(site.length);
    if (path.startsWith('/src/kernel/pyodide-kernel.ts')) {
      await route.fulfill({ contentType: 'text/javascript', body: `
        export class PyodideKernel {
          constructor(status) { this.isReady = true; status('ready'); }
          async namespace() { return []; }
          async complete() { return null; }
        }` });
    } else {
      const response = await route.fetch({ url: baseURL + path });
      await route.fulfill({ response });
    }
  });
});

// The test never installs an app. Stand in for Chrome's one-use prompt.
async function offer(page: Page, outcome = 'accepted') {
  await page.evaluate((outcome) => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => { document.body.dataset.prompt = String(navigator.userActivation.isActive); },
      userChoice: Promise.resolve({ outcome }),
    });
    window.dispatchEvent(event);
  }, outcome);
}

test('hosted Knuth offers installation once, with the normal app home as its start URL', async ({ page }) => {
  await page.goto(site + '/');
  await expect(page.locator('#kernel-status')).toHaveText('Pyodide');
  const manifest = page.locator('link[rel="manifest"]');
  await expect(manifest).toHaveCount(1);
  const info = await manifest.evaluate(async (element: HTMLLinkElement) => {
    const data = await (await fetch(element.href)).json();
    return { ...data, launch: new URL(data.start_url, element.href).href };
  });
  expect(info).toMatchObject({ name: 'Knuth', display: 'standalone', launch: site + '/' });
  expect(info.file_handlers).toEqual([{
    action: './',
    accept: { 'application/x-ipynb+json': ['.ipynb'] },
    launch_type: 'multiple-clients',
  }]);
  await offer(page);
  const button = page.locator('#toast').getByRole('button', { name: 'Install' });
  await expect(button).toBeVisible();
  await button.click();
  await expect(page.locator('body')).toHaveAttribute('data-prompt', 'true');
  await page.locator('#recent-tile').click();
  await expect(page.locator('#install-app')).toBeHidden();
  await page.reload();
  await offer(page, 'dismissed');
  await page.waitForTimeout(1400);
  await expect(button).toBeHidden();
  await page.locator('#recent-tile').click();
  await page.locator('#install-app').click();
  await expect(page.locator('body')).toHaveAttribute('data-prompt', 'true');
  await page.locator('#recent-tile').click();
  await expect(page.locator('#install-app')).toBeHidden();
});

test('an install offer cannot displace the folder choice on a course link', async ({ page }) => {
  const url = 'https://econ-0150.tayweid.io/lesson.py';
  await page.route(url, route => route.fulfill({ body: '# %%\nx = 2\n', headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.goto(site + '/?url=' + encodeURIComponent(url));
  await expect(page.locator('#file-name')).toHaveText('lesson.py');
  await offer(page);
  await page.waitForTimeout(1400);
  await expect(page.getByRole('dialog')).toContainText('lesson.py');
  await expect(page.locator('#install-chip')).toBeHidden();
  await page.getByRole('button', { name: 'Continue without saving' }).click();
  await page.locator('#recent-tile').click();
  await expect(page.locator('#install-app')).toBeVisible();
});
