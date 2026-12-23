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
});
