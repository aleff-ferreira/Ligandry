// Exercise the real public script without accounts, a running pilot or remote assets.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_ROOT } from '../../helpers/fake-api';

const script = readFileSync(resolve(FAKE_ROOT, '../pilot/pilot/static/viewer.js'), 'utf8');
const reference = {
  center: [1, 0, 0],
  protein: { atoms: [[0, 0, 0, 'C'], [0, 1, 0, 'C']], bonds: [[0, 1]] },
  reference: { atoms: [[2, 0, 0, 'S']], bonds: [] },
};
const options = [
  { label: 'First', model: reference.reference },
  { label: 'Second', model: { atoms: [[3, 0, 0, 'C'], [3, 1, 0, 'O']], bonds: [[0, 1]] } },
];

async function preview(page: Page, fail = false) {
  await page.route('**/__entry__/*', route => {
    const file = new URL(route.request().url()).pathname.split('/').at(-1);
    if (file === 'ref') return route.fulfill({ status: fail ? 503 : 200, json: reference });
    if (file === 'viewer.js') return route.fulfill({ contentType: 'text/javascript', body: script });
    return route.fulfill({
      headers: { 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'" },
      contentType: 'text/html',
      body: `<!doctype html><html lang="en-GB"><meta charset="utf-8"><body>
        <label data-pose-select hidden>Pose<select id="pose"><option value="0">First</option><option value="1">Second</option></select></label>
        <script id="calculated-poses" type="application/json">${JSON.stringify(options)}</script>
        <figure data-viewer data-reference="ref"><svg viewBox="0 0 480 300"><g class="drawing"></g></svg>
          <figcaption><span class="view-label"></span><small data-inference hidden></small>
            <div class="rotations" hidden><button data-turn="-1">Left</button><button data-turn="1">Right</button></div>
          </figcaption>
        </figure><script src="viewer.js"></script></body></html>`,
    });
  });
  await page.goto('/__entry__/index');
}

test('reference projection retains the camera, bond list and scale across discrete changes @motion', async ({ page }) => {
  await preview(page);
  const atoms = page.locator('.drawing circle.ligand');
  const bonds = page.locator('.drawing line');
  await expect(atoms).toHaveCount(1);
  await expect(bonds).toHaveCount(1);
  const scale = 130 / 7;
  const x = () => atoms.evaluate(node => Number(node.getAttribute('cx')));
  expect(await x()).toBeCloseTo(240 + scale * Math.cos(-0.8), 5);
  await expect(page.locator('.distance text')).toHaveText('2 Å');
  const length = await page.locator('.distance path').evaluate(node => (node as SVGPathElement).getBBox().width);
  expect(length).toBeCloseTo(2 * scale, 4);
  const left = page.getByRole('button', { name: 'Left' });
  await left.focus();
  await page.keyboard.press('Enter');
  await expect.poll(x).toBeCloseTo(240 + scale * Math.cos(-1.12), 5);
  const before = await page.locator('circle.protein').evaluateAll(nodes => nodes.map(n => n.getAttribute('cx')).sort());
  await page.getByRole('combobox').selectOption('1');
  await expect(atoms).toHaveCount(2);
  await expect(bonds).toHaveCount(2);
  await expect(page.locator('.view-label')).toContainText('Second');
  expect(await page.locator('circle.protein').evaluateAll(nodes => nodes.map(n => n.getAttribute('cx')).sort())).toEqual(before);
  await page.getByRole('combobox').selectOption('0');
  expect(await x()).toBeCloseTo(240 + scale * Math.cos(-1.12), 5);
  await expect(page.locator('defs linearGradient')).toHaveCount(1);
});

test('an unavailable reference leaves the diagram empty and the controls hidden', async ({ page }) => {
  await preview(page, true);
  await expect(page.locator('.view-label')).toHaveText('Could not load the visualisation.');
  await expect(page.locator('.drawing > *')).toHaveCount(0);
  await expect(page.locator('[data-viewer]')).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('[data-inference]')).toBeHidden();
  await expect(page.locator('.rotations')).toBeHidden();
  await expect(page.locator('#pose')).toBeHidden();
});
