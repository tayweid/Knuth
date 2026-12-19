import { expect, test } from '@playwright/test';

// Exercise the real CDN runtime and PyPI when changing Pyodide. Keep the
// ordinary browser suite independent of package downloads.
test('browser Python installs wheels and runs a statistics notebook', async ({ page }) => {
  test.skip(process.env.KNUTH_TEST_PYODIDE !== '1', 'Set KNUTH_TEST_PYODIDE=1 for live package downloads');
  test.setTimeout(180_000);
  // Use the page's normal CSP with just the kernel under test.
  await page.route('**/src/main.ts', (route) => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { PyodideKernel } = await import('/src/kernel/pyodide-kernel.ts');
    const installed: string[] = [];
    const failures: string[] = [];
    const kernel = new PyodideKernel(undefined, {
      onDependency(event) {
        if (event.state === 'installed') installed.push(event.distribution);
        if (event.state === 'failed') failures.push(`${event.distribution}: ${event.error}`);
      },
    });
    const figures: string[] = [];
    const run = await kernel.run(`
# %pip install seaborn==0.13.2
from packaging.tags import sys_tags
assert any(tag.platform == "pyemscripten_2025_0_wasm32" for tag in sys_tags())
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
import seaborn as sns
import statsmodels.api as sm
from sklearn.linear_model import LinearRegression
data = pd.DataFrame({"x": [1, 2, 3, 4], "y": [3, 5, 8, 9]})
fit = sm.OLS(data.y, sm.add_constant(data.x)).fit()
slope = LinearRegression().fit(data[["x"]], data.y).coef_[0]
assert np.isclose(fit.params.x, slope)
fig, ax = plt.subplots()
sns.scatterplot(data=data, x="x", y="y", ax=ax)
round(float(slope), 2)
`, {
      onFigures: (svgs) => figures.push(...svgs),
    }, { preamble: '# /// script\n# dependencies = ["numpy"]\n# ///' });
    if (!run.ok || failures.length) throw new Error([...failures, run.traceback].join('\n'));
    const table = await kernel.table('data');
    const saved = await kernel.artifacts();
    await kernel.restart();
    const fresh = await kernel.run('"data" in globals()');
    kernel.close();
    return {
      installed, slope: run.result, rows: table.total_rows, reset: fresh.result,
      plotted: figures.length === 1 && figures[0].includes('<svg') && saved.figures.fig === figures[0],
    };
  });
  expect(result.installed).toEqual(['numpy', 'seaborn==0.13.2']);
  expect(result).toMatchObject({ slope: '2.1', rows: 4, reset: 'False', plotted: true });
});
