import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_TRACKED } from './fixture-docs.ts';
import { buildSite, createFixture, removeFixture, type SiteFixture } from './fixture.ts';

const ORIGIN = 'https://docs.test';

// Needs `npx playwright install chromium`; CI and local runs opt in with DOCS_TEST_PLAYWRIGHT=1.
describe.runIf(process.env.DOCS_TEST_PLAYWRIGHT === '1')('filter row in the browser', () => {
  let fixture: SiteFixture;
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    fixture = await createFixture(FIXTURE_TRACKED);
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
      expect(await areaLinks()).toEqual(['Core 1', 'Data & storage 2']);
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
      expect(await status()).toBe('3 packages');
      // From the text field over All and Core to Driver.
      for (const key of ['Tab', 'Tab', 'Tab', 'Enter']) await page.keyboard.press(key);
      expect(await rows()).toEqual(['@spinajs/gamma']);
      expect(new URL(page.url()).search).toBe('?kind=Driver');
    });

    it('lists everything without JavaScript and hides the filter', async () => {
      const context = await browser.newContext({ javaScriptEnabled: false });
      const plain = await context.newPage();
      await plain.route(`${ORIGIN}/**`, (route) => {
        const { pathname } = new URL(route.request().url());
        return route.fulfill({ path: join(fixture.outDir, pathname.endsWith('/') ? `${pathname}index.html` : pathname) });
      });
      await plain.goto(`${ORIGIN}/packages/?q=delta`);
      expect(await plain.locator('[data-filter]:visible').count()).toBe(3);
      expect(await plain.locator('.filter').isVisible()).toBe(false);
      await context.close();
    });
  });
});
