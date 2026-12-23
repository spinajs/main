import { unified } from '@astrojs/markdown-remark';
import { describe, expect, it } from 'vitest';
import { rehypeTables } from '../src/markdown/rehype-tables.ts';
import { remarkFeatureCards } from '../src/markdown/remark-feature-cards.ts';

const renderer = await unified({ smartypants: false, remarkPlugins: [remarkFeatureCards], rehypePlugins: [rehypeTables] }).createRenderer({ syntaxHighlight: false });
const html = async (...lines: string[]): Promise<string> => (await renderer.render(lines.join('\n'), { frontmatter: {} })).code.replaceAll('\n', '');

const HEADER = ['| Feature | What it does |', '| --- | --- |'];

describe('remarkFeatureCards', () => {
  it('makes a card of each row, with the markup of Card.astro and no heading', async () => {
    expect(await html('## Features', '', ...HEADER, '| [Register `X`](01-a.md) | `DI.register()`, see [keys](02-b.md) |', '| Plain | No link |')).toBe(
      '<h2 id="features">Features</h2><ul class="dp-cards not-content" role="list">' +
        '<li class="dp-card"><p class="dp-card__title"><a href="01-a.md">Register <code>X</code></a></p><p class="dp-card__text"><code>DI.register()</code>, see <a href="02-b.md">keys</a></p></li>' +
        '<li class="dp-card"><p class="dp-card__title">Plain</p><p class="dp-card__text">No link</p></li></ul>',
    );
  });

  it('keeps the heading and the text of each group', async () => {
    const page = await html('## Features', '', '### Guide', '', 'Intro.', '', ...HEADER, '| A | a |', '', '### More', '', ...HEADER, '| B | b |');
    expect(page.match(/<h3[^>]*>[^<]*|<p>[^<]*|<ul/g)).toEqual(['<h3 id="guide">Guide', '<p>Intro.', '<ul', '<h3 id="more">More', '<ul']);
  });

  it('leaves tables with other columns and tables of other sections alone', async () => {
    const page = await html('## Features', '', '| Page | Content |', '| --- | --- |', '| A | a |', '', '## Options', '', ...HEADER, '| B | b |');
    expect(page.match(/<table>/g)).toHaveLength(2);
    expect(page).not.toContain('dp-card');
  });
});
