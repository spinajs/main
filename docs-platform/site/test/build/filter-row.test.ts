import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_TRACKED } from './fixture-docs.ts';
import { buildSite, createFixture, removeFixture, type SiteFixture } from './fixture.ts';

const ORIGIN = 'https://docs.test';
const PARTS = Array.from({ length: 8 }, (_, index) => `part-${String(index + 1)}`);
const row = (name: string): string => `| [\`@spinajs/${name}\`](${name}/README.md) | The ${name} package | Contracts |\n`;
const TABLE = '| Package | What it covers | Kind |\n| --- | --- | --- |\n';
/** Ten packages in the second area, and a fourth area. */
const TRACKED = {
  ...FIXTURE_TRACKED,
  'docs/README.md': `${FIXTURE_TRACKED['docs/README.md'] ?? ''}${PARTS.map(row).join('')}\n## Files\n\n${TABLE}${row('files')}\n## Jobs\n\n${TABLE}${row('jobs')}`,
  ...Object.fromEntries(
    [...PARTS, 'files', 'jobs'].flatMap((name) => [
      [`docs/${name}/README.md`, `# \`@spinajs/${name}\`\n\nText.\n`],
      [`packages/${name}/package.json`, `{ "name": "@spinajs/${name}", "version": "1.2.3" }\n`],
    ]),
  ),
};

// Needs `npx playwright install chromium`; CI and local runs opt in with DOCS_TEST_PLAYWRIGHT=1.
describe.runIf(process.env.DOCS_TEST_PLAYWRIGHT === '1')('filter row in the browser', () => {
  let fixture: SiteFixture;
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    fixture = await createFixture(TRACKED);
    const { code, output } = await buildSite(fixture, {}, ['--config', 'test/build/design.config.ts']);
    expect(code, output).toBe(0);
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser.close();
    await removeFixture(fixture);
  });

  beforeEach(async () => {
    page = await browser.newPage();
    await page.route(`${ORIGIN}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      return route.fulfill({ path: join(fixture.outDir, pathname.endsWith('/') ? `${pathname}index.html` : pathname) });
    });
    await page.goto(`${ORIGIN}/parts/`);
  });

  afterEach(async () => {
    await page.close();
  });

  const choose = (value: string): Promise<void> => page.click(`button[data-value="${value}"]`);
  const shown = (): Promise<string[]> => page.locator('[data-filter]:visible h3').allTextContents();
  const status = (): Promise<string | null> => page.textContent('.filter [role="status"]');

  it('hides the other items, also when the page gives them a display of its own', async () => {
    await page.addStyleTag({ content: '.dp-cards .dp-card { display: grid; }' });
    await choose('Core');
    expect(await shown()).toEqual(['Dependency injection']);
    expect(await status()).toBe('1 of 4 examples');
  });

  // The page is a landing page, too; a file of its own would need another build.
  it('fills the window without a page title, and keeps the menu on phones', async () => {
    expect(await page.locator('.dp-page-title').count()).toBe(0);
    expect(await page.locator('.dp-landing').boundingBox()).toMatchObject({ x: 0, width: 1280 });
    expect(await page.locator('main').evaluate((main) => getComputedStyle(main).padding)).toBe('0px');
    const menu = page.locator('button[popovertarget="starlight__sidebar"]');
    expect(await menu.isVisible()).toBe(false);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await menu.isVisible()).toBe(true);
  });

  it('hides a group when nothing in it is left', async () => {
    const group = page.locator('.dp-cards:has([data-filter])');
    await group.evaluate((element) => {
      element.setAttribute('data-filter-group', '');
    });
    expect(await group.isVisible()).toBe(true);
    await page.fill('.filter input', 'nothing has this');
    expect(await group.isVisible()).toBe(false);
  });

  it('does not search text that is hidden from screen readers', async () => {
    await page.fill('.filter input', 'example');
    expect(await shown()).toEqual([]);
  });

  it('follows the address when the reader goes back', async () => {
    await choose('Core');
    await page.evaluate(() => {
      location.hash = 'ci';
    });
    await choose('HTTP');
    await page.goBack();
    expect(new URL(page.url()).search).toBe('?part=Core');
    await expect.poll(shown).toEqual(['Dependency injection']);
    expect(await page.getAttribute('button[data-value="Core"]', 'aria-pressed')).toBe('true');
  });

  describe('on the package index', () => {
    const rows = (): Promise<string[]> => page.locator('[data-filter]:visible a').allTextContents();
    const headings = (): Promise<string[]> => page.locator('section h2:visible').allTextContents();
    const areaLinks = async (): Promise<string[]> => (await page.locator('nav a[href^="#"]:visible').allTextContents()).map((text) => text.replace(/\s+/g, ' ').trim());

    beforeEach(async () => {
      await page.goto(`${ORIGIN}/packages/`);
    });

    it('counts what is left in an area, and hides an empty one with its link', async () => {
      expect(await areaLinks()).toEqual(['Core 1', 'Data & storage 10', 'Files 1', 'Jobs 1']);
      await page.getByRole('searchbox').fill('delta');
      expect(await rows()).toEqual(['@spinajs/delta']);
      expect(await headings()).toEqual(['Data & storage']);
      expect(await areaLinks()).toEqual(['Data & storage 1']);
      expect(await page.locator('section:visible .count').textContent()).toBe('1');
    });

    it('does not find a word made from the end of one cell and the start of the next', async () => {
      for (const word of ['deltaExperimental', 'ExperimentalJoins', 'bothIntegration']) {
        await page.getByRole('searchbox').fill(word);
        expect(await rows(), word).toEqual([]);
      }
    });

    it('works with the keyboard and offers a way back when nothing is found', async () => {
      await page.getByRole('searchbox').focus();
      await page.keyboard.type('nothing has this');
      expect(await status()).toBe('No packages match “nothing has this”.');
      expect(await rows()).toEqual([]);
      expect(await page.getByRole('heading', { name: 'Areas' }).isVisible()).toBe(false);
      await page.getByRole('button', { name: 'Clear filter' }).press('Enter');
      expect(await status()).toBe('13 packages');
      // From the text field over All and Core to Driver.
      for (const key of ['Tab', 'Tab', 'Tab', 'Enter']) await page.keyboard.press(key);
      expect(await rows()).toEqual(['@spinajs/gamma']);
      expect(new URL(page.url()).search).toBe('?kind=Driver');
    });

    it('unfolds what the filter finds, and folds it again', async () => {
      expect(await rows()).toHaveLength(10);
      expect(await rows()).not.toContain('@spinajs/part-8');
      await page.getByRole('searchbox').fill('package');
      expect(await rows()).toEqual(['@spinajs/alpha', ...PARTS.map((name) => `@spinajs/${name}`), '@spinajs/files', '@spinajs/jobs']);
      expect(await page.getByText('Show fewer').isVisible()).toBe(false);
      await page.getByRole('searchbox').fill('');
      expect(await rows()).toHaveLength(10);
      await page.getByText('Show 2 more').click();
      expect(await rows()).toHaveLength(12);
      expect(await page.getByText('Show fewer').isVisible()).toBe(true);
    });

    it('unfolds the area of a link and of the address', async () => {
      await page.click('nav a[href="#jobs"]');
      expect(await rows()).toContain('@spinajs/jobs');
      await page.reload();
      expect(await rows()).toContain('@spinajs/jobs');
    });

    it('sorts by name, and goes back to the areas with a link to one', async () => {
      await page.getByLabel('Sort').selectOption('By name');
      expect(await rows()).toEqual(['alpha', 'delta', 'files', 'gamma', 'jobs', ...PARTS].map((name) => `@spinajs/${name}`));
      expect(await headings()).toEqual([]);
      await page.click('nav a[href="#data--storage"]');
      expect(await headings()).toEqual(['Core', 'Data & storage', 'Files']);
      expect((await rows()).slice(0, 3)).toEqual(['@spinajs/alpha', '@spinajs/gamma', '@spinajs/delta']);
      expect(await page.getByLabel('Sort').inputValue()).toBe('area');
    });

    it('lists everything without JavaScript and hides the filter', async () => {
      const context = await browser.newContext({ javaScriptEnabled: false });
      const plain = await context.newPage();
      await plain.route(`${ORIGIN}/**`, (route) => {
        const { pathname } = new URL(route.request().url());
        return route.fulfill({ path: join(fixture.outDir, pathname.endsWith('/') ? `${pathname}index.html` : pathname) });
      });
      await plain.goto(`${ORIGIN}/packages/?q=delta`);
      expect(await plain.locator('[data-filter]:visible').count()).toBe(10);
      for (const summary of await plain.locator('.areas summary').all()) await summary.click();
      expect(await plain.locator('[data-filter]:visible').count()).toBe(13);
      expect(await plain.locator('.filter').isVisible()).toBe(false);
      await context.close();
    });
  });
});
