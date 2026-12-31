import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AxeBuilder } from '@axe-core/playwright';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDocsTree } from '../../src/content/tree.ts';
import { buildSite, createFixture, readDesignTree, readDist, removeFixture, type SiteFixture } from './fixture.ts';

const ORIGIN = 'https://docs.test';
const PLAYWRIGHT = process.env.DOCS_TEST_PLAYWRIGHT === '1';
// One of each kind. /parts/ has every variant of the shared parts.
const PAGES = ['/', '/docs/', '/packages/', '/http/', '/http/02-controllers-and-routing/', '/http/recipes/', '/blocks/', '/whats-new-4.0/', '/examples/', '/tooling/', '/compiler/diagnostics/', '/compiler/diagnostics/DI002/', '/integrations/', '/parts/', '/404.html'];

describe('pages of the design fixture', () => {
  let fixture: SiteFixture;
  let examples: string;
  let tooling: string;

  beforeAll(async () => {
    fixture = await createFixture(await readDesignTree());
    const { code, output } = await buildSite(fixture, { DOCS_MERMAID: PLAYWRIGHT ? 'svg' : 'source' }, ['--config', 'test/build/design.config.ts']);
    expect(code, output).toBe(0);
    [examples, tooling] = await Promise.all([readDist(fixture, 'examples/index.html'), readDist(fixture, 'tooling/index.html')]);
  });

  afterAll(async () => {
    await removeFixture(fixture);
  });

  const current = (html: string): string[] => [...(/<nav class="tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '').matchAll(/<a href="([^"]+)" aria-current="true"/g)].map(([, url]) => String(url));

  const serve = (page: Page): Promise<unknown> =>
    page.route(`${ORIGIN}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      return route.fulfill({ path: join(fixture.outDir, pathname.endsWith('/') ? `${pathname}index.html` : pathname) });
    });

  it('links the product page only to pages of the real docs, and keeps it out of the search', async () => {
    const page = await readDist(fixture, 'index.html');
    const docs = await loadDocsTree(fileURLToPath(new URL('../../../../', import.meta.url)));
    const known = new Set([...docs.map(({ url }) => url), '/', '/packages/']);
    const links = [...page.matchAll(/<a [^>]*href="([^"]+)"/g)].map(([, href = '']) => href);
    expect(links.filter((href) => !href.startsWith('https://') && href !== '#content' && !known.has(href.replace(/#.*/, '')))).toEqual([]);
    expect(links).toEqual(expect.arrayContaining(['/docs/', '/packages/', '/examples/', '/tooling/', '/ai-agents/', '/whats-new-4.0/', '/getting-started/', '/usage/', 'https://github.com/spinajs/main', 'https://ckit.dev/']));
    expect(links.filter((href) => href.startsWith('/packages/#'))).toHaveLength(9);
    expect(page).toMatch(/<a href="\/whats-new-4\.0\/"[^>]*>Read what(?:'|&#39;)s new in 4\.0<\/a>/);
    expect(page).not.toContain('data-pagefind-body');
    expect(page).toContain('<link rel="canonical" href="https://docs.test/">');
    expect([...page.matchAll(/<svg[^>]* aria-label="(\d+)"/g)].map(([, number]) => number)).toEqual(['5', '22', '4', '1', '01', '02', '03', '04']);
  });

  it.runIf(PLAYWRIGHT)('copies the controller of the starter app without the commands around it', async () => {
    const controller = await readFile(new URL('../../../../packages/create-spinajs/templates/base/src/controllers/HealthController.ts', import.meta.url), 'utf8');
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
      const page = await context.newPage();
      await serve(page);
      await page.goto(`${ORIGIN}/`);
      await page.getByRole('button', { name: 'Copy' }).click();
      await page.getByRole('button', { name: 'Copied' }).waitFor();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied.replaceAll('\r\n', '\n')).toBe(controller.replaceAll('\r\n', '\n').trimEnd());
      expect(await page.getByText('Until then this command ends with a 404.').count()).toBe(1);
    } finally {
      await browser.close();
    }
  });

  it.runIf(PLAYWRIGHT)('shows the links of the product page without JavaScript, in one line and without a sideways scroll', async () => {
    const browser = await chromium.launch();
    try {
      for (const width of [320, 390, 1023, 1024, 1440, 1920]) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, javaScriptEnabled: false });
        await serve(page);
        await page.goto(`${ORIGIN}/`);
        const bar = page.getByRole('banner');
        expect((await bar.boundingBox())?.height, `${width}`).toBe(width < 1024 ? 56 : 80);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        if (width < 1024) await bar.getByLabel('Menu').click();
        else await bar.locator('summary:visible').click();
        for (const href of ['/docs/', '/packages/', '/examples/', '/tooling/', '/ai-agents/', '/whats-new-4.0/', '/getting-started/']) expect(await bar.locator(`a[href="${href}"]:visible`).count(), `${href} at ${width}`).toBe(1);
        const boxes = await bar.locator('.home, .links > li, .wide.buttons > a').evaluateAll((all) => all.map((element) => element.getBoundingClientRect()).filter((box) => box.width > 0).map(({ left, right }) => ({ left, right })));
        boxes.forEach((box, index) => {
          expect(box.left, `${width}`).toBeGreaterThanOrEqual((boxes[index - 1]?.right ?? 0) + (index === 0 ? 0 : 12));
        });
        await page.close();
      }
    } finally {
      await browser.close();
    }
  });

  it.runIf(PLAYWRIGHT)('closes the menus of the product page with Escape and with a click outside', async () => {
    const browser = await chromium.launch();
    try {
      for (const width of [390, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 844 } });
        await serve(page);
        await page.goto(`${ORIGIN}/`);
        const menu = page.locator('details[data-menu]:visible');
        const summary = menu.locator('> summary');
        await summary.click();
        await page.getByRole('banner').getByRole('link', { name: 'Tooling' }).focus();
        await page.keyboard.press('Escape');
        expect(await menu.getAttribute('open')).toBeNull();
        expect(await summary.evaluate((element) => element === document.activeElement)).toBe(true);
        await summary.click();
        expect(await menu.getAttribute('open')).toBe('');
        await page.mouse.click(5, 5);
        expect(await menu.getAttribute('open')).toBeNull();
        await page.close();
      }
    } finally {
      await browser.close();
    }
  });

  it('marks the tab of the page', async () => {
    expect(current(examples)).toEqual(['/examples/']);
    expect(current(tooling)).toEqual(['/tooling/']);
    expect(current(await readDist(fixture, 'integrations/index.html'))).toEqual(['/docs/']);
  });

  it('makes a band of each H2 and links those of Tooling from the top', () => {
    for (const [html, ids] of [[examples, ['how-spinajs-fits-together', 'examples-by-part', 'recipes']], [tooling, ['build-and-check', 'generators', 'in-ci', 'related']]] as const) {
      expect([...html.matchAll(/<h2[^>]* id="([^"]+)"/g)].map(([, id]) => id).filter((id) => id !== 'starlight__on-this-page')).toEqual(ids);
    }
    expect([...tooling.matchAll(/<a href="#([^"]+)" class="dp-chip"/g)].map(([, id]) => id)).toEqual(['build-and-check', 'generators', 'in-ci', 'related']);
  });

  it('draws the map with its headings, and puts the link that ends the lead beside the title', () => {
    expect(examples.match(/<li class="dp-map__main">/g)).toHaveLength(2);
    expect(examples).toMatch(/<div class="dp-map__stage">.*id="run-time"/s);
    expect(examples).toMatch(/One container holds it all\.<\/p>\s*<\/div>\s*<a class="dp-card__action" href="\/getting-started\/">Read the core concepts<\/a>/);
  });

  it('offers a filter for each part and shows every example without JavaScript', () => {
    const buttons = [...examples.slice(examples.indexOf('data-param="part"')).matchAll(/<button[^>]* data-value="([^"]+)"[^>]*>/g)].map(([, value]) => value);
    expect(buttons).toEqual(['HTTP', 'Mail']);
    expect(examples.match(/<li class="dp-card" data-filter="(HTTP|Mail)">/g)).toHaveLength(3);
    expect(tooling).not.toContain('data-param');
  });

  it('lists the codes by prefix, also in the sidebar, and counts them per severity', async () => {
    const [index, code] = await Promise.all([readDist(fixture, 'compiler/diagnostics/index.html'), readDist(fixture, 'compiler/diagnostics/DI001/index.html')]);
    expect([...index.matchAll(/<button[^>]* data-value(?:="([^"]*)")?[^>]*>[^<]*<span[^>]*>&#32;(\d+)</g)].map(([, value, count]) => [value, count])).toEqual([[undefined, '3'], ['error', '2'], ['warning', '1'], ['info', '1']]);
    expect(index).toContain('<a href="/compiler/diagnostics/#di--dependency-injection"');
    expect(index).not.toContain('<a href="/compiler/diagnostics/DI002/" aria-current');
    expect(code).toMatch(/<details open[^>]*>\s*<summary[^>]*>\s*<span class="group-label[^>]*>\s*<span class="large[^>]*>DI · Dependency injection</);
  });

  it('shows the facts of a code as chips, and the text after them below', async () => {
    const page = await readDist(fixture, 'compiler/diagnostics/DI002/index.html');
    expect(page).toMatch(/<p class="label[^>]*>[\s\S]*?<\/svg>\s*DI · Dependency injection\s*<\/p>\s*<h1 id="_top" class="code"[^>]*>DI002<\/h1>/);
    expect(page).toMatch(/<div class="dp-lead"[^>]*><p[^>]*>A <code>cycle<\/code> of services<\/p><\/div>/);
    expect([...page.matchAll(/<span class="dp-chip([^"]*)"[^>]*>([^<]*)</g)].map(([, tone, text]) => [tone, text])).toEqual([[' dp-chip--error', 'error'], [' dp-chip--warning', 'warning'], ['', 'spinajs doctor'], ['', 'spinajs build'], ['', 'an error from 5.0']]);
    expect(page).toContain('<p>A warning for an <code>optional</code> edge.</p>');
  });

  it.runIf(PLAYWRIGHT)('clears the filter for a link to a group that it hides', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await serve(page);
      await page.goto(`${ORIGIN}/compiler/diagnostics/?severity=info`);
      const rows = page.locator('.dp-codes tbody tr:visible');
      expect(await rows.count()).toBe(1);
      await page.locator('starlight-toc a', { hasText: 'DI · Dependency injection' }).click();
      expect(await rows.count()).toBe(3);
    } finally {
      await browser.close();
    }
  });

  it('keeps the tables and the samples in Markdown', async () => {
    const markdown = await readDist(fixture, 'examples/README.md');
    expect(markdown).toContain('| Example | What it shows | Part | Packages |');
    expect(markdown).toContain('## The code at a glance');
  });

  it.runIf(PLAYWRIGHT)('keeps the ticks of a checklist until Reset', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await serve(page);
      await page.goto(`${ORIGIN}/blocks/`);
      const boxes = page.locator('.dp-checklist input');
      const status = page.locator('.dp-checklist-progress [role="status"]');
      await page.getByText('Boot in require mode').click();
      await page.reload();
      expect(await status.textContent()).toBe('1 of 2 checked');
      expect(await boxes.evaluateAll((all) => all.map((box) => box.matches(':checked')))).toEqual([true, false]);
      await page.getByRole('button', { name: 'Reset' }).click();
      expect(await boxes.first().evaluate((box) => box === document.activeElement)).toBe(true);
      await page.reload();
      expect(await status.textContent()).toBe('0 of 2 checked');
    } finally {
      await browser.close();
    }
  });

  // Needs `npx playwright install chromium`; CI and local runs opt in with DOCS_TEST_PLAYWRIGHT=1.
  it.runIf(PLAYWRIGHT)('has nothing that breaks a WCAG 2.2 A or AA rule of axe', async () => {
    const browser = await chromium.launch();
    const problems: string[] = [];
    const checkTheme = async (theme: string): Promise<void> => {
      const context = await browser.newContext();
      await context.addInitScript(`localStorage.setItem('starlight-theme', '${theme}')`);
      const page = await context.newPage();
      await serve(page);
      const check = async (name: string): Promise<void> => {
        const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
        problems.push(...violations.flatMap(({ id, nodes }) => nodes.map(({ target, failureSummary }) => `${name} (${theme}): ${id} at ${target.join(' ')}: ${(failureSummary ?? '').replace(/\s+/g, ' ')}`)));
      };
      for (const path of PAGES) {
        await page.goto(ORIGIN + path, { waitUntil: 'networkidle' });
        await check(path);
      }
      await page.goto(`${ORIGIN}/`);
      await page.getByRole('banner').locator('summary:visible').click();
      await check('product menu');
      await page.goto(`${ORIGIN}/blocks/`);
      await page.getByRole('checkbox', { name: 'Boot in require mode' }).check();
      await check('ticked checklist');
      await page.keyboard.press('Control+k');
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('searchbox').waitFor();
      await check('search window without a query');
      await dialog.getByRole('searchbox').fill('qqzzyx');
      await dialog.getByText('No results for').waitFor();
      await check('search window without results');
      await dialog.getByRole('searchbox').fill('controller');
      await dialog.getByRole('listitem').getByRole('link').first().waitFor();
      await check('search window');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${ORIGIN}/http/`);
      await page.click('.menu-button');
      await check('phone menu');
      await page.goto(`${ORIGIN}/`);
      await page.getByLabel('Menu').click();
      await check('phone menu of the product page');
    };
    try {
      await Promise.all(['dark', 'light'].map(checkTheme));
    } finally {
      await browser.close();
    }
    expect(problems.join('\n')).toBe('');
  });
});
