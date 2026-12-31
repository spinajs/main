import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_TRACKED, FIXTURE_UNTRACKED } from './fixture-docs.ts';
import { buildSite, createFixture, listDist, readDist, removeFixture, type BuildResult, type SiteFixture } from './fixture.ts';

let fixture: SiteFixture;
let result: BuildResult;

beforeAll(async () => {
  fixture = await createFixture(FIXTURE_TRACKED, FIXTURE_UNTRACKED);
  result = await buildSite(fixture);
});

afterAll(async () => {
  await removeFixture(fixture);
});

/** The cells of the fact strip, as "label value". */
function cells(html: string): string[] {
  return [...html.matchAll(/<dt[^>]*>(.*?)<\/dt>\s*<dd[^>]*>(.*?)<\/dd>/g)].map(([, label, value]) => `${String(label)} ${String(value).replace('&gt;', '>')}`);
}

/** The links in the list of the sidebar, without the box of the package. */
function sidebarLinks(html: string): string[] {
  const list = /<sl-sidebar-state-persist[\s\S]*?(<ul[\s\S]*?)<\/sl-sidebar-state-persist>/.exec(html)?.[1] ?? '';
  return [...list.matchAll(/<a href="([^"]+)"([^>]*)>/g)].map(([, href, rest]) => `${String(href)}${String(rest).includes('aria-current="page"') ? ' current' : ''}`);
}

describe('site build over a fixture repository', () => {
  it('builds', () => {
    expect(result.code, result.output).toBe(0);
  });

  it('writes one page per tracked Markdown file at its C3 URL', async () => {
    const files = await listDist(fixture);
    for (const page of ['docs/index.html', 'whats-new-4.0/index.html', 'upgrading/4.0/index.html', 'alpha/index.html', 'alpha/01-first/index.html', 'alpha/02-conventions/index.html', 'beta/index.html']) {
      expect(files).toContain(page);
    }
  });

  it('shows the product page at /', async () => {
    expect(await readDist(fixture, 'index.html')).toContain('<html lang="en" class="product"');
    // A redirect of the host would win over the page.
    expect(await listDist(fixture)).not.toContain('_redirects');
  });

  it('publishes nothing from untracked or private folders', async () => {
    const files = await listDist(fixture);
    expect(files.filter((file) => file.includes('superpowers') || file.includes('plans/') || file.includes('secret'))).toEqual([]);
    // Only design.config.ts adds the page with the shared parts.
    expect(files).not.toContain('parts/index.html');
  });

  it('has one H1 on every page, from the page title or from the component of a landing page', async () => {
    for (const file of (await listDist(fixture)).filter((path) => path.endsWith('.html'))) {
      expect((await readDist(fixture, file)).match(/<h1[\s>]/g), file).toHaveLength(1);
    }
  });

  it('has a 404 page that works at every address and is in no list of pages', async () => {
    const html = await readDist(fixture, '404.html');
    expect(html).toContain('<title>Page not found | SpinaJS</title>');
    // The template of a search hit has a placeholder as its address.
    expect([...html.matchAll(/ (?:href|src)="([^"]*)"/g)].map(([, url]) => url).filter((url) => !/^(?:\/|#|https:|\{\{)/.test(url ?? ''))).toEqual([]);
    for (const file of ['sitemap-0.xml', 'llms.txt', 'llms-full.txt']) expect(await readDist(fixture, file), file).not.toMatch(/\/404|Moved or renamed/);
  });

  it('shows the title once and keeps GitHub heading anchors', async () => {
    const html = await readDist(fixture, 'alpha/01-first/index.html');
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain('<title>Configuration | SpinaJS</title>');
    expect(html).toContain('id="configuration-1"');
    expect(html).toContain('id="details"');
    expect(html).toContain('sl-anchor-link');
  });

  it('links the raw Markdown and the GitHub edit page', async () => {
    const html = await readDist(fixture, 'alpha/01-first/index.html');
    expect(html).toMatch(/<link[^>]*rel="alternate"[^>]*type="text\/markdown"[^>]*href="\/alpha\/01-first\.md"/);
    expect(html).toContain('https://github.com/spinajs/main/edit/main/docs/alpha/01-first.md');
  });

  it('rewrites relative links to site URLs and repository links to permalinks', async () => {
    const html = await readDist(fixture, 'alpha/01-first/index.html');
    expect(html).toContain('href="/beta/"');
    expect(html).toContain('href="https://github.com/spinajs/main/blob/fixture-ref/packages/alpha/src/index.ts#L1"');
    expect(html).toContain('href="#details"');
    expect(await readDist(fixture, 'alpha/index.html')).toContain('href="/alpha/01-first/#configuration-1"');
    expect(await readDist(fixture, 'whats-new-4.0/index.html')).toContain('href="/upgrading/4.0/#breaking-changes"');
  });

  it('gives a package a sidebar of its own, and previous and next inside it', async () => {
    const html = await readDist(fixture, 'alpha/01-first/index.html');
    expect(sidebarLinks(html)).toEqual(['/alpha/', '/alpha/01-first/ current', '/alpha/02-conventions/']);
    expect(html).toMatch(/<a class="back" href="\/packages\/"/);
    expect(html).toMatch(/<a class="package" href="\/packages\/#core"[^>]*><span class="area"[^>]*>Core<\/span><span class="name"[^>]*>@spinajs\/alpha<\/span><\/a>/);
    expect(html).toMatch(/<a href="\/alpha\/" rel="prev"[\s\S]*?<span class="link-title[^>]*>@spinajs\/alpha</);
    expect(await readDist(fixture, 'alpha/index.html')).toMatch(/<a href="\/alpha\/01-first\/" rel="next"/);
    // The page after it is a guide and opens the sidebar of the Docs tab.
    expect(html).not.toContain('rel="next"');
    expect(await readDist(fixture, 'beta/index.html')).toMatch(/<a class="package" href="\/packages\/"[^>]*><span class="area"[^>]*>Package<\/span>/);
  });

  it('shows no sidebar in a tab with one page', async () => {
    expect(await readDist(fixture, 'whats-new-4.0/index.html')).not.toContain('sl-sidebar-pane');
  });

  it('renders callouts and status badges', async () => {
    const html = await readDist(fixture, 'alpha/02-conventions/index.html');
    expect(html).toContain('starlight-aside--danger');
    expect(html).toContain('dp-badge--experimental');
    expect(html).toContain('dp-badge--deprecated');
    expect(html).toContain('id="old-api"');
    expect(html).not.toContain('[!CAUTION]');
  });

  it('shows the package kind on the package overview only and in the llms.txt set description', async () => {
    expect(await readDist(fixture, 'alpha/index.html')).toMatch(/<span class="dp-chip dp-chip--accent">Core<\/span>/);
    expect(await readDist(fixture, 'alpha/01-first/index.html')).not.toContain('dp-chip--accent');
    expect(await readDist(fixture, 'llms.txt')).toContain('Core. The alpha package');
  });

  it('keeps the conventions as plain Markdown in .md pages and llms-full.txt', async () => {
    expect(await readDist(fixture, 'alpha/02-conventions.md')).toContain('> [!CAUTION]');
    const full = await readDist(fixture, 'llms-full.txt');
    expect(full).toContain('> [!CAUTION]');
    expect(full).toContain('Status: Deprecated. Use the new one.');
  });

  it('renders tabs, steps and file trees, and loads the tabs script', async () => {
    const html = await readDist(fixture, 'alpha/02-conventions/index.html');
    expect(html).toContain('dp-code-tabs');
    expect(html).toContain('role="tab"');
    expect(html).toContain('class="dp-steps"');
    expect(html).toContain('dp-file-tree');
    expect(html).toMatch(/<div class="dp-table"><div class="dp-table-scroll"><table>/);
    // Starlight and the Markdown actions bring module scripts of their own; only the tabs script names .dp-code-tabs.
    const inline = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1] ?? '');
    const bundled = await Promise.all([...html.matchAll(/<script[^>]*src="\/([^"]+)"/g)].map((match) => readDist(fixture, match[1] ?? '')));
    expect([...inline, ...bundled].some((script) => script.includes('.dp-code-tabs'))).toBe(true);
  });

  it('shows the feature table of a package README as cards and keeps the table in Markdown', async () => {
    const html = await readDist(fixture, 'alpha/index.html');
    expect(html).toMatch(/<li class="dp-card">\s*<p class="dp-card__title"><a href="\/alpha\/01-first\/">Configuration<\/a><\/p>/);
    expect(html).not.toContain('<table>');
    for (const file of ['alpha/README.md', '_llms-txt/alpha.txt']) expect(await readDist(fixture, file)).toContain('| Feature | What it does |');
  });

  it('builds the docs home from the index: start pages, start cards, areas with a count, other page tables, and the MCP config', async () => {
    const html = await readDist(fixture, 'docs/index.html');
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    const text = main.replace(/<(script|style)[\s\S]*?<\/\1>|<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toMatch(/Documentation Fixture documentation The docs of alpha \. Search the docs Ctrl K Upgrading Start here 01 Read first Run alpha once\. Breaking changes For agents Packages Browse by area\. 3 packages in 2 areas Core 1 packages alpha Data &amp; storage 2 packages gamma · delta Guides Guides Conventions alpha in production For AI agents Docs for agents/);
    for (const link of ['/upgrading/4.0/#breaking-changes', '/ai-agents/', '/alpha/02-conventions/', '/packages/#core', '/ai-agents/#mcp-server']) expect(main).toContain(`href="${link}"`);
    // The docs MCP server cites the sections of the index with these.
    for (const id of ['start-here', 'read-first', 'guides', 'core']) expect(main).toContain(`id="${id}"`);
    expect(main).not.toContain('@spinajs/alpha');
  });

  it('gives the docs home an address, a title and a description of its own, keeps it out of the search and its Markdown as it is', async () => {
    const html = await readDist(fixture, 'docs/index.html');
    expect(html).toContain('<title>Fixture documentation</title>');
    expect(html).toContain('<link rel="canonical" href="https://docs.test/docs/"');
    expect(await readDist(fixture, 'sitemap-0.xml')).toContain('<loc>https://docs.test/docs/</loc>');
    expect(html).toMatch(/<meta name="description" content="The docs of alpha\."/);
    expect(html).toMatch(/<meta property="og:description" content="The docs of alpha\."/);
    expect(html).not.toContain('data-pagefind-body');
    const full = await readDist(fixture, 'llms-full.txt');
    expect(full.match(/The docs of/g)).toHaveLength(1);
    expect(full.match(/^# .*$/m)?.[0]).toBe('# Fixture documentation');
  });

  it('puts the facts of a package after Install, or above the first section, and keeps all text in its place', async () => {
    const order = (html: string, ...parts: string[]): void => {
      const main = html.slice(html.indexOf('<main'));
      const places = parts.map((part) => main.indexOf(part));
      expect(places).not.toContain(-1);
      expect(places).toEqual([...places].sort((a, b) => a - b));
    };
    const gamma = await readDist(fixture, 'gamma/index.html');
    order(gamma, 'dp-lead', 'More about gamma.', 'id="install"', '>npm</span>', 'Then set', '<dl', '<details', '/tree/main/packages/gamma"', 'id="quick-start"', 'id="not-in-this-package"', 'id="package-used-by"');
    expect(cells(gamma)).toEqual(['Version v4 (next)', 'License MIT', 'Node.js >=22', 'Dependencies 0 @spinajs', 'Used by 14 packages']);
    expect(gamma).not.toContain('Depends on');
    const alpha = await readDist(fixture, 'alpha/index.html');
    order(alpha, '<dl', 'id="features"', 'id="package-depends-on"');
    // Its package.json has no licence and no engine.
    expect(cells(alpha)).toEqual(['Version v4 (next)', 'Dependencies 2 @spinajs', 'Used by 0 packages']);
    expect(await readDist(fixture, 'beta/index.html')).not.toContain('<dl');
  });

  it('links the packages that have a page and folds more than 12', async () => {
    const alpha = await readDist(fixture, 'alpha/index.html');
    expect(alpha).toMatch(/<a href="\/gamma\/" class="dp-chip">gamma<\/a>/);
    expect(alpha).toMatch(/<span class="dp-chip">user-01<\/span>/);
    const [visible = '', folded = ''] = (await readDist(fixture, 'gamma/index.html')).split('id="package-used-by"')[1]?.split('<summary') ?? [];
    expect(visible.match(/class="dp-chip"/g)).toHaveLength(12);
    expect(folded).toMatch(/^[^>]*>\s*2 more/);
    expect(folded.match(/class="dp-chip"/g)).toHaveLength(2);
  });

  it('lists the computed sections in "On this page" but not in Markdown, and leaves out the green box', async () => {
    const html = await readDist(fixture, 'gamma/index.html');
    const list = /<starlight-toc[\s\S]*?<\/starlight-toc>/.exec(html)?.[0] ?? '';
    expect([...list.matchAll(/href="#([^"]+)"/g)].map((match) => match[1])).toEqual(['_top', 'install', 'quick-start', 'package-used-by']);
    for (const file of ['gamma/README.md', '_llms-txt/gamma.txt', 'llms-full.txt']) {
      const text = await readDist(fixture, file);
      expect(text).toContain('## Not in this package');
      expect(text).not.toContain('user-01');
    }
  });

  it('keeps the package name whole in the two-tone title', async () => {
    const title = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(await readDist(fixture, 'gamma/index.html'))?.[1] ?? '';
    expect(title.replace(/<[^>]*>/g, '')).toBe('@spinajs/gamma');
  });

  it('renders mermaid fences as code when DOCS_MERMAID=source', async () => {
    const html = await readDist(fixture, 'alpha/index.html');
    expect(html).toContain('data-language="mermaid"');
    expect(html).not.toContain('class="mermaid-diagram"');
  });

  it('serves every page verbatim at its rawUrl', async () => {
    expect(await readDist(fixture, 'alpha/01-first.md')).toBe(FIXTURE_TRACKED['docs/alpha/01-first.md']);
    expect(await readDist(fixture, 'README.md')).toBe(FIXTURE_TRACKED['docs/README.md']);
    expect(await readDist(fixture, 'upgrading/4.0.md')).toBe(FIXTURE_TRACKED['docs/upgrading/4.0.md']);
  });

  it('writes llms.txt with one set per package and absolute links', async () => {
    const index = await readDist(fixture, 'llms.txt');
    expect(index).toContain('https://docs.test/_llms-txt/alpha.txt');
    expect(index).toContain('https://docs.test/_llms-txt/beta.txt');
    const alpha = await readDist(fixture, '_llms-txt/alpha.txt');
    expect(alpha.match(/^# Configuration$/gm)).toHaveLength(1);
    expect(alpha).toContain('## Configuration');
    expect(alpha).toContain('(https://docs.test/beta/)');
    expect(alpha).toContain('(https://docs.test/alpha/01-first/#details)');
    expect(alpha).not.toContain('../beta/README.md');
  });

  it('keeps only overviews in llms-small and everything in llms-full', async () => {
    const small = await readDist(fixture, 'llms-small.txt');
    const full = await readDist(fixture, 'llms-full.txt');
    expect(small).toContain('# @spinajs/alpha');
    expect(small).not.toContain('Second heading with the title text');
    expect(full).toContain('Second heading with the title text');
    expect(full).not.toContain('Secret plan');
  });

  it('shows the way to a page, its lead and its package above the text', async () => {
    const html = await readDist(fixture, 'alpha/01-first/index.html');
    const crumbs = /<nav aria-label="Breadcrumb"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
    expect(crumbs).toMatch(/<li[^>]*><a href="\/packages\/"[^>]*>Packages<\/a><\/li><li[^>]*>Core<\/li><li[^>]*><a href="\/alpha\/"[^>]*>@spinajs\/alpha<\/a><\/li><li aria-current="page"[^>]*>Configuration<\/li>/);
    expect(html).toMatch(/<div class="dp-lead">\s*<p>Intro\.<\/p><\/div>\s*<ul class="dp-chips[^>]*>\s*<li>\s*<a href="\/alpha\/" class="dp-chip">@spinajs\/alpha<\/a>/);
    for (const page of ['docs/index.html', 'whats-new-4.0/index.html']) expect(await readDist(fixture, page)).not.toContain('aria-label="Breadcrumb"');
  });

  it("prints the What's new page as a landing page with every heading id, the topics as a list and only computed numbers", async () => {
    const html = await readDist(fixture, 'whats-new-4.0/index.html');
    expect(html).toMatch(/<figcaption class="header" data-label="terminal"><\/figcaption><pre data-language="sh"[^>]*><code><div class="ec-line dp-command">/);
    expect(html).toMatch(/What's new · v4\.0 \(next\)|What&#39;s new · v4\.0 \(next\)/);
    for (const id of ['the-tour', 'doctor--build', 'no-sample', 'known-limits-in-40']) expect(html.match(new RegExp(`<h[23][^>]* id="${id}"`, 'g')), id).toHaveLength(1);
    const list = /<starlight-toc[\s\S]*?<\/starlight-toc>/.exec(html)?.[0] ?? '';
    expect([...list.matchAll(/href="#([^"]+)"/g)].map((match) => match[1])).toEqual(['doctor--build', 'no-sample']);
    expect(html).toContain('Text below the lead.');
    // Alpha, delta and gamma have a page and a package.json; alpha names no Node.js version.
    expect([...html.matchAll(/<span class="dp-chip">([^<]*)<\/span>/g)].map((match) => match[1])).toEqual(['3 packages']);
    expect(html).not.toContain('Other releases');
    expect(html).not.toContain('starlight__on-this-page');
  });

  it('lists the headings in the side column and in the article', async () => {
    const html = await readDist(fixture, 'alpha/01-first/index.html');
    expect(html.match(/<a href="#details"/g)).toHaveLength(3);
    expect(html).toContain('2 sections');
    expect(html).not.toContain('mobile-starlight-toc');
    // No heading, no list; the actions stay.
    const beta = await readDist(fixture, 'beta/index.html');
    expect(beta).not.toContain('On this page');
    expect(beta).toContain('Copy page as Markdown');
  });

  it('offers the page actions and tags pages with their package for search', async () => {
    const html = await readDist(fixture, 'alpha/01-first/index.html');
    // One place per window width. csp-check.ts takes the first, which must be the one of the side column.
    expect(html.match(/<button[^>]*class="markdown-copy"[^>]*data-raw-url="\/alpha\/01-first\.md"[^>]*>Copy page as Markdown<\/button>/g)).toHaveLength(2);
    expect(html.indexOf('markdown-copy')).toBeLessThan(html.indexOf('<main'));
    expect(html.match(/Edit this page on GitHub/g)).toHaveLength(2);
    expect(html).toContain('data-pagefind-filter="package:alpha"');
    expect((await listDist(fixture)).some((file) => file.startsWith('pagefind/filter/'))).toBe(true);
  });

  it('keeps the button in the header that SearchButton.astro clicks, on every page of the docs', async () => {
    for (const file of (await listDist(fixture)).filter((path) => path.endsWith('.html') && path !== 'index.html')) {
      expect(await readDist(fixture, file), file).toMatch(/<site-search(?:(?!<\/site-search>)[\s\S])*<button[^>]*\sdata-open-modal[\s>=]/);
    }
  });

  it('shows the tabs that have a landing page and marks the one of the page', async () => {
    const tabs = async (page: string): Promise<string[]> =>
      [...(/<nav class="tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(await readDist(fixture, page))?.[1] ?? '').matchAll(/<a [^>]*>/g)].map(([tag]) => tag.replace(/ data-astro-[^\s>]*/g, ''));
    expect(await tabs('whats-new-4.0/index.html')).toEqual(['<a href="/docs/">', '<a href="/packages/">', '<a href="/whats-new-4.0/" aria-current="true">']);
    expect(await tabs('docs/index.html')).toEqual(['<a href="/docs/" aria-current="true">', '<a href="/packages/">', '<a href="/whats-new-4.0/">']);
    // The landing page itself has no docs entry.
    for (const page of ['alpha/index.html', 'packages/index.html']) expect(await tabs(page)).toEqual(['<a href="/docs/">', '<a href="/packages/" aria-current="true">', '<a href="/whats-new-4.0/">']);
  });

  it('lists the packages of docs/README.md by area, with kind, text and status, and keeps the page out of the search', async () => {
    const html = await readDist(fixture, 'packages/index.html');
    const text = (markup: string): string => markup.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace('@spinajs/ ', '@spinajs/').trim();
    const sections = [...html.matchAll(/<section id="([^"]*)"[^>]*data-filter-group[^>]*>([\s\S]*?)<\/section>/g)].map(([, id, body = '']) => ({
      id,
      head: text(body.slice(0, body.indexOf('<ul'))),
      rows: [...body.matchAll(/<li [^>]*data-filter="([^"]*)"[^>]*>([\s\S]*?)<\/li>/g)].map(([, kind, row = '']) => [kind, /href="([^"]*)"/.exec(row)?.[1], text(row)]),
    }));
    expect(sections).toEqual([
      { id: 'core', head: 'Core 1 The core of the fixture.', rows: [['Core', '/alpha/', '@spinajs/alpha The alpha package Core']] },
      {
        id: 'data--storage',
        head: 'Data &amp; storage 2',
        rows: [
          ['Driver', '/gamma/', '@spinajs/gamma A driver on alpha Driver'],
          ['Integration', '/delta/', '@spinajs/delta Experimental Joins both Integration'],
        ],
      },
    ]);
    expect([...html.matchAll(/<a href="#(core|data--storage)"/g)].map(([, id]) => id)).toEqual(['core', 'data--storage']);
    expect([...html.slice(html.indexOf('<main')).matchAll(/<button[^>]*data-value(?:="([^"]*)")?/g)].map(([, value]) => value)).toEqual([undefined, 'Core', 'Driver', 'Integration']);
    expect(html).not.toContain('data-pagefind-body');
  });

  it('names the version in the header and in the phone menu, before its release', async () => {
    for (const page of ['alpha/index.html', '404.html']) {
      expect((await readDist(fixture, page)).match(/<a class="version" href="\/whats-new-4\.0\/"[^>]*><span[^>]*>Version <\/span>v4 \(next\)<\/a>/g), page).toHaveLength(2);
    }
  });

  it('links npm on no page before the release', async () => {
    for (const file of (await listDist(fixture)).filter((path) => path.endsWith('.html'))) expect(await readDist(fixture, file), file).not.toContain('npmjs.com');
  });

  it('has the icon that every page names', async () => {
    expect(await readDist(fixture, 'alpha/index.html')).toMatch(/<link rel="shortcut icon" href="\/favicon\.svg"/);
    expect(await listDist(fixture)).toContain('favicon.svg');
  });

  it('sets the stored theme before the page can paint', async () => {
    const html = await readDist(fixture, 'alpha/index.html');
    expect(html).toMatch(/<html[^>]*data-theme="dark"/);
    const script = html.indexOf("localStorage.getItem('starlight-theme') === 'light'");
    expect(script).toBeGreaterThan(0);
    expect(html.lastIndexOf('<script', script)).toBe(html.lastIndexOf('<script>', script));
    expect(script).toBeLessThan(html.indexOf('rel="stylesheet"'));
    expect(script).toBeLessThan(html.indexOf('<body'));
    expect(html).not.toContain('prefers-color-scheme');
  });

  it('serves the fonts itself and preloads the text font', async () => {
    const html = await readDist(fixture, 'alpha/index.html');
    const fonts = [...html.matchAll(/url\("?([^")]+\.woff2)"?\)/g)].map((match) => match[1] ?? '');
    expect(new Set(fonts).size).toBe(5);
    const files = await listDist(fixture);
    for (const font of fonts) expect(files).toContain(font.slice(1));
    expect(html.match(/<link rel="preload"[^>]*as="font"/g)).toHaveLength(2);
  });

  it('gives code one set of colours and highlights every language without a warning', async () => {
    const html = await readDist(fixture, 'alpha/02-conventions/index.html');
    expect(html).toContain('--0:');
    expect(html).not.toContain('--1:');
    expect(result.output).not.toContain('promql');
  });

  it('uses the theme module: logos and the link to llms.txt', async () => {
    const html = await readDist(fixture, 'alpha/index.html');
    expect(html).toMatch(/<img[^>]*src="\/_astro\/logo-dark\.[^"]*\.svg"/);
    expect(html).toMatch(/<img[^>]*src="\/_astro\/logo-light\.[^"]*\.svg"/);
    expect(html).toContain('href="/llms.txt"');
  });
});

describe('site build after the release of 4.0.0', () => {
  it('shows the released version and links npm, but not for a private package', async () => {
    const tracked = Object.entries(FIXTURE_TRACKED).map(([path, content]) => [path, path.endsWith('package.json') ? content.replaceAll('1.2.3', '4.0.0') : content] as const);
    const released = await createFixture({ ...Object.fromEntries(tracked), 'docs/whats-new-4.1.md': FIXTURE_TRACKED['docs/whats-new-4.0.md']?.replaceAll('4.0', '4.1').replace('upgrading/4.1.md', 'upgrading/4.0.md') ?? '', 'packages/beta/package.json': '{ "name": "@spinajs/beta", "version": "0.0.1", "private": true }\n' });
    try {
      const { code, output } = await buildSite(released);
      expect(code, output).toBe(0);
      const gamma = await readDist(released, 'gamma/index.html');
      expect(gamma.match(/<a class="version"[^>]*><span[^>]*>Version <\/span>v4\.0<\/a>/g)).toHaveLength(2);
      expect(cells(gamma)[0]).toBe('Version 4.0.0');
      expect(gamma).toMatch(/<ul class="links[^>]*>\s*<li[^>]*>\s*<a href="https:\/\/www\.npmjs\.com\/package\/@spinajs\/gamma"/);
      expect(gamma).toContain('View on npm');
      expect((await readDist(released, 'packages/index.html')).match(/<span class="version"[^>]*>4\.0\.0<\/span>/g)).toHaveLength(3);
      const beta = await readDist(released, 'beta/index.html');
      expect(cells(beta)[0]).toBe('Version 0.0.1');
      expect(beta).not.toContain('npmjs.com/package/');
      expect(beta).toContain('href="https://www.npmjs.com/org/spinajs"');
      const news = await readDist(released, 'whats-new-4.0/index.html');
      expect(news).toMatch(/new · v4\.0</);
      expect(news).toMatch(/Other releases:<\/li>\s*<li[^>]*>\s*<a href="\/whats-new-4\.1\/" class="dp-chip">4\.1<\/a>/);
      const next = await readDist(released, 'whats-new-4.1/index.html');
      expect(next).toContain('new · v4.1 (next)');
      // Its numbers are not known before its release.
      expect(next).not.toMatch(/\d packages</);
    } finally {
      await removeFixture(released);
    }
  });
});

describe.runIf(process.env.DOCS_TEST_PLAYWRIGHT === '1')('site build with Mermaid SVGs', () => {
  it('inlines a light and a dark SVG and shows a diagram Mermaid cannot parse as code', async () => {
    const broken = '# `@spinajs/beta`\n\n```mermaid\nsequenceDiagram\n  A->>B: one; two\n```\n';
    const svgFixture = await createFixture({ ...FIXTURE_TRACKED, 'docs/beta/README.md': broken });
    try {
      const svgResult = await buildSite(svgFixture, { DOCS_MERMAID: 'svg' });
      expect(svgResult.code, svgResult.output).toBe(0);
      const html = await readDist(svgFixture, 'alpha/index.html');
      expect(html).toContain('class="mermaid-diagram"');
      expect(html.match(/<svg[^>]*id="mmd-/g)).toHaveLength(2);
      expect(svgResult.output).toContain('docs/beta/README.md');
      expect(await readDist(svgFixture, 'beta/index.html')).not.toContain('class="mermaid-diagram"');
    } finally {
      await removeFixture(svgFixture);
    }
  });
});
