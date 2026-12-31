import { unified } from '@astrojs/markdown-remark';
import { expect, it } from 'vitest';
import { remarkSystemMap } from '../src/markdown/remark-system-map.ts';

const renderer = await unified({ smartypants: false, remarkPlugins: [remarkSystemMap] }).createRenderer({ syntaxHighlight: false });
const html = async (...lines: string[]): Promise<string> => (await renderer.render(lines.join('\n'), { frontmatter: {} })).code.replaceAll('\n', '');

const STAGES = ['### Build', '', '1. **Your code**: models · jobs', '2. ***`app.json`***: `di`, one list', '   - a.json · types', '', '### Run', '', '- **Data**: ORM · fs', ''];
const FLOW = ['### A request', '', '1. Request', '2. ***Your action***', ''];

it('draws the stages side by side and a list of names as a row', async () => {
  const page = await html('## How SpinaJS fits together', '', 'Lead.', '', ...STAGES, ...FLOW, '## Other', '', ...STAGES);
  const chips = (...names: string[]): string => `<ul class="dp-chips" role="list">${names.map((name) => `<li><span class="dp-chip">${name}</span></li>`).join('')}</ul>`;
  expect(page.slice(0, page.indexOf('<h2 id="other">'))).toBe(
    '<h2 id="how-spinajs-fits-together">How SpinaJS fits together</h2><p>Lead.</p>' +
      '<div class="dp-map not-content"><div class="dp-map__stage"><h3 id="build">Build</h3><ol role="list">' +
      '<li><div class="dp-map__card"><p class="dp-map__name">Your code</p><p class="dp-map__text">models · jobs</p></div></li>' +
      `<li class="dp-map__main"><div class="dp-map__card"><p class="dp-map__name"><code>app.json</code></p><p class="dp-map__text"><code>di</code>, one list</p></div>${chips('a.json', 'types')}</li></ol></div>` +
      `<div class="dp-map__stage"><h3 id="run">Run</h3><ul role="list"><li><div class="dp-map__card"><p class="dp-map__name">Data</p>${chips('ORM', 'fs')}</div></li></ul></div></div>` +
      '<div class="dp-map__flow not-content"><h3 id="a-request">A request</h3><ol role="list"><li>Request</li><li class="dp-map__main">Your action</li></ol></div>',
  );
  expect(page.slice(page.indexOf('<h2 id="other">'))).not.toContain('dp-map');
});
