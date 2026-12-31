import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_TRACKED } from './fixture-docs.ts';
import { buildSite, createFixture, removeFixture, type SiteFixture } from './fixture.ts';

const ORIGIN = 'https://docs.test';
const PHONE = { width: 390, height: 844 };

// Needs `npx playwright install chromium`; CI and local runs opt in with DOCS_TEST_PLAYWRIGHT=1.
describe.runIf(process.env.DOCS_TEST_PLAYWRIGHT === '1')('header, phone menu, contents list and footer in the browser', () => {
  let fixture: SiteFixture;
  let browser: Browser;

  beforeAll(async () => {
    const recipes = Array.from({ length: 25 }, (_, index) => [`docs/alpha/recipes/${String(index + 10)}-recipe.md`, `# Recipe ${String(index + 10)}\n\nText.\n`] as const);
    fixture = await createFixture({ ...FIXTURE_TRACKED, ...Object.fromEntries(recipes), 'docs/getting-started.md': '# Getting started\n\nText.\n', 'docs/examples/README.md': '# Examples\n\nText.\n', 'docs/tooling.md': '# Tooling\n\nText.\n', 'docs/beta/01-long.md': `# Long\n\n## One\n\n${'Text.\n\n'.repeat(40)}## Two\n\n${'Text.\n\n'.repeat(40)}` });
    const { code, output } = await buildSite(fixture);
    expect(code, output).toBe(0);
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser.close();
    await removeFixture(fixture);
  });

  async function open(path: string, options: BrowserContextOptions): Promise<Page> {
    const page = await browser.newPage(options);
    await page.route(`${ORIGIN}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      return route.fulfill({ path: join(fixture.outDir, pathname.endsWith('/') ? `${pathname}index.html` : pathname) });
    });
    await page.goto(ORIGIN + path);
    return page;
  }

  it.each([
    { width: 800, parts: 4 },
    { width: 1152, parts: 5 }, // The version label joins at 72rem.
  ])('keeps tabs, search and buttons apart at $width px', async ({ width, parts }) => {
    const page = await open('/tooling/', { viewport: { width, height: 800 } });
    const boxes = await page.locator('.tabs, site-search > button, .buttons > :is(a, button):visible').evaluateAll((elements) =>
      elements.map((element) => {
        const { left, right } = element.getBoundingClientRect();
        return { left, right };
      }),
    );
    expect(boxes).toHaveLength(parts);
    boxes.reduce((left, right) => {
      expect(right.left).toBeGreaterThanOrEqual(left.right + 12);
      return right;
    });
    expect(boxes.at(-1)?.right).toBeLessThanOrEqual(width);
    await page.close();
  });

  it.each(['/alpha/', '/404.html'])('opens the menu on a phone without JavaScript on %s', async (path) => {
    const page = await open(path, { viewport: PHONE, javaScriptEnabled: false });
    const menu = page.locator('#starlight__sidebar');
    await page.keyboard.press('Tab');
    await page.locator('.menu-button').press('Enter');
    expect(await menu.getByRole('link', { name: "What's new" }).first().isVisible()).toBe(true);
    // Hidden behind the menu, the rest of the page is no tab stop.
    expect(await page.locator('.site-footer').isVisible()).toBe(false);
    expect(await page.locator('main').isVisible()).toBe(false);
    await page.keyboard.press('Escape');
    expect(await menu.isVisible()).toBe(false);
    await page.close();
  });

  it('has targets of 44 px in the phone header and menu', async () => {
    const page = await open('/alpha/', { viewport: PHONE });
    await page.click('.menu-button');
    const sizes = await page
      .locator('.page > .header :is(a, button):visible, .page > .sidebar :is(a, button, summary):visible')
      .evaluateAll((elements) => elements.map((element) => ({ text: element.textContent.trim(), height: element.getBoundingClientRect().height })));
    expect(sizes.length).toBeGreaterThan(8);
    expect(sizes.filter(({ height }) => height < 44)).toEqual([]);
    const tops = await page.locator('.page > .sidebar .tools > *').evaluateAll((tools) => tools.map((tool) => tool.getBoundingClientRect().top));
    expect(tops).toHaveLength(3);
    expect(new Set(tops).size).toBe(1);
    await page.close();
  });

  it('leads from Getting started to the docs home, in the breadcrumb and in the phone menu', async () => {
    const page = await open('/getting-started/', { viewport: PHONE });
    const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' });
    expect(await breadcrumb.getByRole('listitem').allTextContents()).toEqual(['Docs', 'Getting started']);
    expect(await breadcrumb.getByRole('link', { name: 'Docs' }).getAttribute('href')).toBe('/docs/');
    await page.click('.menu-button');
    expect(await page.locator('#starlight__sidebar a[aria-current="true"]').getAttribute('href')).toBe('/docs/');
    await page.close();
  });

  it('unmarks the heading in the contents list after a jump back to the top', async () => {
    const page = await open('/beta/01-long/', { viewport: { width: 1440, height: 800 } });
    const list = page.locator('starlight-toc');
    expect(await list.getByRole('link').allTextContents()).toEqual(['One', 'Two']);
    await list.getByRole('link', { name: 'Two' }).click();
    await list.locator('[aria-current]', { hasText: 'Two' }).waitFor();
    await page.goBack();
    await list.locator('[aria-current]:visible').waitFor({ state: 'detached' });
    const borders = await list.getByRole('link').evaluateAll((links) => links.map((link) => getComputedStyle(link).borderInlineStartColor));
    expect(borders.map((color) => color === 'rgba(0, 0, 0, 0)')).toEqual([false, true]);
    await page.close();
  });

  it("marks the current topic of a What's new page, with its number below the header", async () => {
    const page = await open('/whats-new-4.0/', { viewport: { width: 1440, height: 500 } });
    const list = page.locator('starlight-toc');
    await list.getByRole('link', { name: 'No sample' }).click();
    await list.locator('[aria-current]', { hasText: 'No sample' }).waitFor();
    expect((await page.locator('.topic', { hasText: 'No sample' }).locator('.level-h3').boundingBox())?.y).toBeGreaterThanOrEqual(64);
      await page.close();
    });

  it('scrolls the sidebar to the current page, but not after a click in it', async () => {
    const page = await open('/alpha/recipes/34-recipe/', { viewport: { width: 1440, height: 600 } });
    const sidebar = page.locator('#starlight__sidebar');
    const current = sidebar.locator('[aria-current="page"]');
    const scrollTop = (): Promise<number> => sidebar.evaluate((element) => element.scrollTop);
    const box = await current.boundingBox();
    expect(box?.y).toBeGreaterThan(64);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(600);
    expect(await page.evaluate(() => scrollY)).toBe(0);
    await sidebar.evaluate((element) => {
      element.scrollTop = 300;
    });
    // The next page puts the scroll position back before its fonts are there.
    await page.route('**/*.woff2', async (route) => {
      await setTimeout(300);
      await route.fallback();
    });
    await sidebar.getByRole('link', { name: 'Recipe 20' }).click();
    await page.waitForURL('**/20-recipe/');
    expect(await current.textContent()).toBe('Recipe 20');
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
    });
    expect(await scrollTop()).toBe(300);
    await page.close();
  });

  it('shows the footer over the full width, below the sidebar', async () => {
    const page = await open('/alpha/', { viewport: { width: 1440, height: 800 } });
    await page.evaluate(() => {
      scrollTo(0, document.documentElement.scrollHeight);
    });
    const footer = await page.locator('.site-footer').boundingBox();
    const sidebar = await page.locator('#starlight__sidebar').boundingBox();
    expect(footer?.width).toBe(1440);
    expect((sidebar?.y ?? 0) + (sidebar?.height ?? 0)).toBeLessThanOrEqual((footer?.y ?? 0) + 1);
    await page.close();
  });
});
