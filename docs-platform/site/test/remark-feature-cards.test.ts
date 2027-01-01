import { unified } from '@astrojs/markdown-remark';
import { describe, expect, it } from 'vitest';
import { rehypeTables } from '../src/markdown/rehype-tables.ts';
import { remarkFeatureCards } from '../src/markdown/remark-feature-cards.ts';

const renderer = await unified({ smartypants: false, remarkPlugins: [remarkFeatureCards], rehypePlugins: [rehypeTables] }).createRenderer({ syntaxHighlight: false });
const html = async (...lines: string[]): Promise<string> => (await renderer.render(lines.join('\n'), { frontmatter: {} })).code.replaceAll('\n', '');

const HEADER = ['| Feature | What it does |', '| --- | --- |'];

describe('remarkFeatureCards', () => {
  it('makes a card of each row, with the markup of Card.astro and no heading', async () => {
    expect(await html('## Features', '', ...HEADER, '| [Register `X`](01-a.md) | `DI.register()`, see [keys](02-b.md) |')).toBe(
      '<h2 id="features">Features</h2><ul class="dp-cards not-content" role="list">' +
        '<li class="dp-card"><p class="dp-card__title"><a href="01-a.md">Register <code>X</code></a></p><p class="dp-card__text"><code>DI.register()</code>, see <a href="02-b.md">keys</a></p></li></ul>',
    );
  });

  it('keeps the heading and the text of each group', async () => {
    const page = await html('## Features', '', '### Guide', '', 'Intro.', '', ...HEADER, '| [A](01-a.md) | a |', '', '### More', '', ...HEADER, '| [B](02-b.md) | b |');
    expect(page.match(/<h3[^>]*>[^<]*|<p>[^<]*|<ul/g)).toEqual(['<h3 id="guide">Guide', '<p>Intro.', '<ul', '<h3 id="more">More', '<ul']);
  });

  it('leaves tables with other columns and tables of other sections alone', async () => {
    const page = await html('## Features', '', '| Page | Content |', '| --- | --- |', '| A | a |', '', '## Options', '', ...HEADER, '| B | b |');
    expect(page.match(/<table>/g)).toHaveLength(2);
    expect(page).not.toContain('dp-card');
  });

  it('puts the command and the packages of a tool on its card', async () => {
    expect(await html('## Build', '', '| Tool | What you get | Command | Packages |', '| --- | --- | --- | --- |', '| [Doctor](doctor.md) | Mistakes | `npx spinajs doctor` | `compiler`, `cli` |')).toContain(
      '<ul class="dp-cards dp-cards--large not-content" role="list"><li class="dp-card"><p class="dp-card__title"><a href="doctor.md">Doctor</a></p><p class="dp-card__text">Mistakes</p>' +
        '<p class="dp-card__command"><code>npx spinajs doctor</code></p><div class="dp-card__foot"><span class="dp-card__note"><code>compiler</code>, <code>cli</code></span></div></li></ul>',
    );
  });

  const EXAMPLES = ['## Examples by part', '', '| Example | What it shows | Part | Packages |', '| --- | --- | --- | --- |', '| [API](00-api.md) | All | End to end | `http` |', '| [DI](01-di.md) | A service | Core | `di` |', '', '## The code at a glance', '', 'Extracts.', '', '### [DI](01-di.md)', '', '```ts', 'DI.get()', '```', ''];

  it('moves a sample into the card with the same link and drops the headings that are left without text', async () => {
    const page = await html(...EXAMPLES, '## Recipes');
    expect(page.match(/<h[23][^>]*>/g)).toEqual(['<h2 id="examples-by-part">', '<h2 id="recipes">']);
    const [, api, di] = page.split('<li class="dp-card"');
    expect(api).toMatch(/^ data-filter="End to end"><div class="dp-card__head"><span class="dp-card__label">End to end<\/span><\/div>/);
    expect(api).not.toContain('dp-card__code');
    expect(di).toMatch(/<div class="dp-card__code"><pre><code class="language-ts">DI\.get\(\)<\/code><\/pre><\/div><div class="dp-card__foot">.*<span class="dp-card__action" aria-hidden="true">Open example<\/span>/);
    expect(page).toContain('<p>Extracts.</p>');
  });

  it('keeps a sample without a card where it is written', async () => {
    const page = await html(...EXAMPLES, '### [Gone](09-gone.md)', '', '```ts', 'gone()', '```');
    expect(page).toMatch(/<h2 id="the-code-at-a-glance">.*<h3 id="gone">.*gone\(\)/);
  });

  it('makes a card with one place to go a link, and lists several places at the bottom', async () => {
    const page = await html('## Data', '', '| Tool | How | What it does | Where |', '| --- | --- | --- | --- |', '| Prisma | Recipe | A client | [Use Prisma](prisma.md) |', '| PGlite | Package | In process | [`orm-pglite`](pglite.md) |', '| Redis | Package | Stores | [`a`](a.md), [`b`](b.md) |');
    const [, prisma, pglite, redis] = page.split('<li class="dp-card">');
    expect(prisma).toContain('<p class="dp-card__title"><a href="prisma.md">Prisma</a><span class="dp-chip">Recipe</span></p>');
    expect(prisma).not.toContain('Use Prisma');
    expect(prisma).toContain('<span class="dp-card__action" aria-hidden="true">Read the guide</span>');
    expect(pglite).toContain('<p class="dp-card__title"><a href="pglite.md">PGlite</a><span class="dp-chip dp-chip--accent">Package</span></p>');
    for (const card of [pglite, redis]) expect(card).not.toContain('dp-card__action');
    expect(pglite).toContain('<span class="dp-card__note"><code>orm-pglite</code></span>');
    expect(redis).toContain('<p class="dp-card__title">Redis<span class="dp-chip dp-chip--accent">Package</span></p>');
    expect(redis).toContain('<span class="dp-card__note"><a href="a.md"><code>a</code></a>, <a href="b.md"><code>b</code></a></span>');
  });
});
