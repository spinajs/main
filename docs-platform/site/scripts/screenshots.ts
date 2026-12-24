import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright';
import { loadDocsTree } from '../src/content/tree.ts';
import { buildDesign, DESIGN_FIXTURE, DESIGN_ROOT, serveDesign } from '../test/build/design-fixture.ts';

// Starlight shows the sidebar from 50rem on; below it the menu button opens it.
const VIEWPORTS = [
  { width: 390, height: 844, header: 56, sidebar: false },
  { width: 768, height: 1024, header: 56, sidebar: false },
  { width: 1440, height: 900, header: 64, sidebar: true },
] as const;
const THEMES = ['dark', 'light'] as const;
// Not made from Markdown. The shared parts come from test/build/design.config.ts.
const ASTRO_PAGES = [
  { id: 'packages', url: '/packages/' },
  { id: 'parts', url: '/parts/' },
  { id: 'not-found', url: '/404.html' },
];

type Viewport = (typeof VIEWPORTS)[number];
type Theme = (typeof THEMES)[number];

const { values } = parseArgs({
  options: {
    page: { type: 'string', multiple: true },
    theme: { type: 'string' },
    // Takes the pictures of the last build; for a second look, not after a change.
    'no-build': { type: 'boolean', default: false },
  },
});

const themes = THEMES.filter((theme) => values.theme === undefined || theme === values.theme);
if (themes.length === 0) throw new Error(`--theme is ${THEMES.join(' or ')}`);
if (!values['no-build']) await buildDesign();
// Ids and not URLs: Git Bash rewrites an argument that starts with a slash.
const allPages = [...(await loadDocsTree(DESIGN_FIXTURE.repoRoot)), ...ASTRO_PAGES];
const unknown = values.page?.filter((id) => !allPages.some((page) => page.id === id)) ?? [];
if (unknown.length > 0) throw new Error(`no fixture page ${unknown.join(', ')}; the pages are ${allPages.map((page) => page.id).join(', ')}`);
const pages = allPages.filter((page) => values.page?.includes(page.id) ?? true);

const started = performance.now();
const { origin, server } = await serveDesign();
const browser = await chromium.launch();
try {
  const runs = themes.flatMap((theme) => VIEWPORTS.map((viewport) => shoot(browser, origin, theme, viewport)));
  const problems = (await Promise.all(runs)).flat();
  for (const problem of problems) console.log(problem);
  if (problems.length > 0) process.exitCode = 1;
  console.log(`${pages.length * runs.length} pictures and the open phone menu in ${join(DESIGN_ROOT, 'screenshots')}, ${problems.length} problems, ${((performance.now() - started) / 1000).toFixed(1)} s`);
} finally {
  await browser.close();
  await server.stop();
}

async function shoot(browser: Browser, origin: string, theme: Theme, viewport: Viewport): Promise<string[]> {
  const { width, height } = viewport;
  const context = await browser.newContext({ viewport: { width, height } });
  await context.addInitScript(`localStorage.setItem('starlight-theme', '${theme}')`);
  const page = await context.newPage();
  const problems: string[] = [];
  let current = '';
  const report = (problem: string): void => {
    problems.push(`${current} ${theme} ${width}: ${problem}`);
  };
  page.on('pageerror', (error) => {
    report(error.message);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') report(`console: ${message.text()} ${message.location().url}`);
  });
  const dir = join(DESIGN_ROOT, 'screenshots', `${theme}-${width}`);
  await mkdir(dir, { recursive: true });
  for (const { id, url } of pages) {
    current = id;
    await page.goto(new URL(url, origin).href, { waitUntil: 'networkidle' });
    for (const problem of await layoutProblems(page, theme, viewport)) report(problem);
    await page.screenshot({ path: join(dir, `${id.replaceAll('/', '_')}.png`), fullPage: true });
  }
  const first = pages[0];
  if (!viewport.sidebar && first !== undefined) {
    current = 'menu';
    await page.goto(new URL(first.url, origin).href, { waitUntil: 'networkidle' });
    await page.click('.menu-button');
    await page.screenshot({ path: join(dir, 'menu.png') });
  }
  await context.close();
  return problems;
}

async function layoutProblems(page: Page, theme: Theme, viewport: Viewport): Promise<string[]> {
  const seen = await page.evaluate(() => {
    const content = document.querySelector('.sl-markdown-content');
    return {
      theme: document.documentElement.dataset.theme,
      scrollWidth: document.documentElement.scrollWidth,
      header: document.querySelector('header')?.getBoundingClientRect().height,
      hasSidebar: document.documentElement.hasAttribute('data-has-sidebar'),
      landingLeft: document.querySelector('.dp-landing')?.getBoundingClientRect().left,
      overflow: content === null ? 0 : content.scrollWidth - content.clientWidth,
    };
  });
  const hasSidebar = viewport.sidebar && seen.hasSidebar;
  const sidebar = await page.locator('#starlight__sidebar').isVisible();
  return [
    ...(seen.theme === theme ? [] : [`theme is ${String(seen.theme)}`]),
    ...(seen.scrollWidth <= viewport.width ? [] : [`page scrolls sideways, content is ${seen.scrollWidth} px wide`]),
    ...(seen.overflow <= 0 ? [] : [`content is ${seen.overflow} px wider than its column`]),
    ...(seen.header === viewport.header ? [] : [`header is ${String(seen.header)} px high, expected ${viewport.header}`]),
    ...((seen.landingLeft ?? 0) === 0 ? [] : [`landing page starts at ${String(seen.landingLeft)} px, expected 0`]),
    ...(sidebar === hasSidebar ? [] : [`sidebar is ${sidebar ? 'visible' : 'hidden'}`]),
  ];
}
