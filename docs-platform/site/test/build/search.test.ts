import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_TRACKED } from './fixture-docs.ts';
import { buildSite, createFixture, readDist, removeFixture, type SiteFixture } from './fixture.ts';

const ORIGIN = 'https://docs.test';
const DOCS = {
  'docs/getting-started.md': '# Getting started\n\n**From leaf to cup.**\n\nWhere a teapot begins.\n',
  'docs/examples/README.md': '# Examples\n\n**One cup. Then the next.**\n\nA teapot to copy.\n',
  'docs/gamma/README.md': '# `@spinajs/gamma`\n\nMakes a teapot.\n',
  'docs/beta/01-tea.md': '# Tea\n\nThe teapot of a pkg takes `<img src=x onerror="document.title = 1">` as text.\n',
  'docs/beta/02-gamma.md': '# Gamma\n\nGamma, a spoon.\n',
  ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`docs/beta/${index + 10}-cup.md`, `# Cup ${index}\n\nA saucer.\n`])),
};

// Needs `npx playwright install chromium`; CI and local runs opt in with DOCS_TEST_PLAYWRIGHT=1.
describe.runIf(process.env.DOCS_TEST_PLAYWRIGHT === '1')('search window in the browser', () => {
  let fixture: SiteFixture;
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    fixture = await createFixture({ ...FIXTURE_TRACKED, ...DOCS });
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
    await page.route(`${ORIGIN}/**`, async (route) => {
      const { pathname } = new URL(route.request().url());
      const path = join(fixture.outDir, pathname.endsWith('/') ? `${pathname}index.html` : pathname);
      await access(path).then(
        () => route.fulfill({ path }),
        () => route.fulfill({ status: 404, path: join(fixture.outDir, '404.html') }),
      );
    });
  });

  afterEach(async () => {
    await page.close();
  });

  const dialog = () => page.getByRole('dialog', { name: 'Search the docs' });
  const field = () => dialog().getByRole('searchbox');
  const hits = () => dialog().getByRole('listitem').getByRole('link');
  const status = () => dialog().getByRole('status').textContent();
  const groups = (): Promise<string[]> => dialog().locator('.group:visible').allTextContents();
  const focused = (): Promise<string> => page.evaluate(() => document.activeElement?.textContent.trim() ?? '');

  async function search(query: string, path = '/alpha/'): Promise<void> {
    await page.goto(ORIGIN + path);
    await page.locator('site-search button[data-open-modal]:enabled').waitFor();
    await page.keyboard.press('Control+k');
    await field().fill(query);
  }

  it('moves with the arrows, opens with Enter and says what is found', async () => {
    await search('teapot');
    await expect.poll(() => hits().allTextContents()).toHaveLength(4);
    expect(await status()).toBe('4 results for teapot');
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe((await hits().first().textContent())?.trim());
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    expect(await field().evaluate((input) => input === document.activeElement)).toBe(true);
    await page.keyboard.press('ArrowDown');
    const url = await hits().first().getAttribute('href');
    await page.keyboard.press('Enter');
    await page.waitForURL(ORIGIN + String(url));
  });

  it('opens the first hit with Enter in the field, but never one of the text before', async () => {
    await search('saucer');
    await hits().first().waitFor();
    await field().fill('teapot');
    await page.keyboard.press('Enter');
    await expect.poll(status).toBe('4 results for teapot');
    expect(new URL(page.url()).pathname).toBe('/alpha/');
    await hits().first().waitFor();
    const url = await hits().first().getAttribute('href');
    await page.keyboard.press('Enter');
    await page.waitForURL(ORIGIN + String(url));
  });

  it('puts the page of a package first for its name, and a page with the word in its text before one with it in the label', async () => {
    await search('gamma');
    await expect.poll(() => hits().first().getAttribute('href')).toBe('/gamma/');
    // Pages of packages have "Pkg" as their label.
    await field().fill('pkg');
    await expect.poll(() => hits().first().getAttribute('href')).toBe('/beta/01-tea/');
  });

  it('keeps the focus on the field while Pagefind loads, and selects the old query', async () => {
    const loaded = Promise.withResolvers<undefined>();
    await page.route(`${ORIGIN}/pagefind/pagefind-component-ui.js`, async (route) => {
      await loaded.promise;
      await route.fallback();
    });
    await page.goto(`${ORIGIN}/alpha/`);
    const opener = page.locator('site-search button[data-open-modal]');
    await opener.click();
    await page.keyboard.press('Space');
    expect(await dialog().isVisible()).toBe(true);
    loaded.resolve(undefined);
    await field().fill('teapot');
    await hits().first().waitFor();
    await dialog().getByRole('button', { name: 'Esc' }).click();
    await opener.click();
    await page.keyboard.type('saucer');
    expect(await field().inputValue()).toBe('saucer');
  });

  it.each(['Escape', 'Control+k'])('closes with %s and gives the focus back', async (key) => {
    await page.goto(`${ORIGIN}/alpha/`);
    const opener = page.locator('site-search button[data-open-modal]');
    await opener.click();
    await field().fill('teapot');
    await hits().first().waitFor();
    await page.keyboard.press(key);
    expect(await dialog().isVisible()).toBe(false);
    expect(await opener.evaluate((button) => button === document.activeElement)).toBe(true);
  });

  it('groups the hits and limits them to the chosen scope', async () => {
    await search('teapot');
    await expect.poll(async () => (await hits().allTextContents()).sort()).toEqual(['Doc Getting started Docs', 'Doc Tea Packages / @spinajs/beta', 'Ex Examples Examples', 'Pkg @spinajs/gamma Packages / Data & storage']);
    expect((await groups()).sort()).toEqual(['Docs', 'Examples', 'Packages']);
    const scope = dialog().getByRole('button', { name: 'Packages' });
    await scope.click();
    await expect.poll(async () => (await hits().allTextContents()).sort()).toEqual(['Pkg @spinajs/gamma Packages / Data & storage']);
    expect(await scope.getAttribute('aria-pressed')).toBe('true');
    expect(await dialog().locator('[aria-pressed="true"]').count()).toBe(1);
  });

  it('shows markup from a page and from the query as text', async () => {
    await search('<img src=x onerror="document.title = 1">');
    await expect.poll(status).toContain('for <img src=x');
    await field().fill('onerror');
    await expect.poll(() => dialog().getByRole('listitem').locator('p').textContent()).toContain('<img src=x');
    expect(await dialog().locator('mark').allTextContents()).not.toEqual([]);
    expect(await dialog().locator('img').count()).toBe(0);
  });

  it('shows the best hits of a group, then all, and loads them when the reader comes to them', async () => {
    await search('saucer');
    await expect.poll(() => hits().count()).toBe(4);
    await dialog().getByRole('button', { name: 'Show all 30' }).click();
    expect(await focused()).toBe('Docs');
    await expect.poll(() => hits().count()).toBeGreaterThan(4);
    expect(await status()).toBe('30 results for saucer');
    expect(await hits().count()).toBeLessThan(30);
    await field().focus();
    for (let step = 0; step < 30; step += 1) {
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => hits().count()).toBeGreaterThan(Math.min(step + 1, 29));
    }
    expect(await hits().last().evaluate((link) => link === document.activeElement)).toBe(true);
  });

  it('says so when nothing is found', async () => {
    await search('qqzzyx');
    await dialog().getByText('No results for “qqzzyx”').waitFor();
    expect(await status()).toBe('0 results for qqzzyx');
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toContain('Browse all packages');
    await page.keyboard.press('Enter');
    await page.waitForURL(`${ORIGIN}/packages/`);
  });

  it('offers the pages opened last and the start pages before a query', async () => {
    await search('gamma');
    await expect.poll(() => hits().first().getAttribute('href')).toBe('/gamma/');
    await page.keyboard.press('Enter');
    await page.waitForURL(`${ORIGIN}/gamma/`);
    await page.locator('site-search button[data-open-modal]:enabled').waitFor();
    await page.keyboard.press('Control+k');
    await field().waitFor();
    expect(await groups()).toEqual(['Recent', 'Start here']);
    expect(await hits().evaluateAll((links) => links.map((link) => link.getAttribute('href')))).toEqual(['/gamma/', '/upgrading/4.0/']);
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown']) await page.keyboard.press(key);
    expect(await focused()).toContain('Upgrading');
  });

  it.each(['pagefind-component-ui.js', 'pagefind.js'])('says so when %s does not load', async (file) => {
    await page.route(`${ORIGIN}/pagefind/${file}`, (route) => route.abort());
    await page.goto(`${ORIGIN}/alpha/`);
    await page.locator('site-search button[data-open-modal]').click();
    await dialog().getByText('Search is not available').waitFor();
  });

  it('opens with the query of a search button on the page', async () => {
    await page.goto(`${ORIGIN}/parts/`);
    const button = page.locator('button[data-opens-search]').first();
    await button.evaluate((element: HTMLButtonElement) => {
      element.value = 'saucer';
    });
    await button.click();
    await expect.poll(status).toBe('30 results for saucer');
    expect(await field().inputValue()).toBe('saucer');
    await page.keyboard.press('Escape');
    // The query belongs to that button, not to the window.
    await page.locator('site-search button[data-open-modal]').click();
    await expect.poll(() => field().inputValue()).toBe('');
  });

  it('fills the window of a phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${ORIGIN}/alpha/`);
    await page.locator('site-search button[data-open-modal]').click();
    expect(await dialog().boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    await dialog().getByRole('button', { name: 'Cancel' }).click();
    expect(await dialog().isVisible()).toBe(false);
  });

  it('shows the best matches for an address without a page, and searches for its words', async () => {
    await page.goto(`${ORIGIN}/docs/beta/03-tea-pot.md`);
    const matches = page.getByRole('region', { name: 'Best matches' });
    const first = matches.getByRole('listitem').first();
    await first.waitFor();
    expect(await first.getByRole('link', { name: 'Tea' }).getAttribute('href')).toBe('/beta/01-tea/');
    expect(await first.locator('.dp-card__text').textContent()).toContain('<img src=x onerror=');
    expect(await page.locator('main img, header a[aria-current]').count()).toBe(0);
    await page.locator('main').getByRole('button', { name: 'Search the docs for “beta tea pot”' }).click();
    await expect.poll(() => field().inputValue()).toBe('beta tea pot');
  });

  it.each(['/qqzzyx', '/%3Cimg%20src=x%20onerror=alert(1)%3E', '/%E0%A4%A'])('shows %s as text, and no matches when no title has its words', async (path) => {
    const loaded = page.waitForResponse('**/pagefind/pagefind.*.pf_meta');
    await page.goto(ORIGIN + path);
    await loaded;
    await page.waitForLoadState('networkidle');
    expect(await page.locator('main').innerText()).toContain(`No page at ${path}`);
    expect(await page.getByText('Best matches').isVisible()).toBe(false);
    expect(await page.locator('main img').count()).toBe(0);
  });

  it('keeps the links of the 404 page without JavaScript', async () => {
    const plain = await browser.newPage({ javaScriptEnabled: false });
    await plain.setContent(await readDist(fixture, '404.html'));
    const main = plain.locator('main');
    expect(await main.getByRole('link').evaluateAll((links) => links.map((link) => link.getAttribute('href')))).toEqual(['/docs/', '/packages/', 'https://github.com/spinajs/main/issues/new']);
    expect(await main.innerText()).not.toMatch(/No page at|Best matches/);
    await plain.close();
  });
});
