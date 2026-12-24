import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSite, createFixture, readDesignTree, readDist, removeFixture, type SiteFixture } from './fixture.ts';

describe('landing pages with cards', () => {
  let fixture: SiteFixture;
  let examples: string;
  let tooling: string;

  beforeAll(async () => {
    fixture = await createFixture(await readDesignTree());
    const { code, output } = await buildSite(fixture);
    expect(code, output).toBe(0);
    [examples, tooling] = await Promise.all([readDist(fixture, 'examples/index.html'), readDist(fixture, 'tooling/index.html')]);
  });

  afterAll(async () => {
    await removeFixture(fixture);
  });

  const current = (html: string): string[] => [...(/<nav class="tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '').matchAll(/<a href="([^"]+)" aria-current="true"/g)].map(([, url]) => String(url));

  it('marks the tab of the page', async () => {
    expect(current(examples)).toEqual(['/examples/']);
    expect(current(tooling)).toEqual(['/tooling/']);
    expect(current(await readDist(fixture, 'integrations/index.html'))).toEqual(['/getting-started/']);
  });

  it('makes a band of each H2 and links them from the top', () => {
    for (const [html, ids] of [[examples, ['how-spinajs-fits-together', 'examples-by-part', 'recipes']], [tooling, ['build-and-check', 'generators', 'in-ci', 'related']]] as const) {
      expect([...html.matchAll(/<h2[^>]* id="([^"]+)"/g)].map(([, id]) => id).filter((id) => id !== 'starlight__on-this-page')).toEqual(ids);
      expect([...html.matchAll(/<a href="#([^"]+)" class="dp-chip"/g)].map(([, id]) => id)).toEqual(ids);
    }
  });

  it('offers a filter for each part and shows every example without JavaScript', () => {
    const buttons = [...examples.matchAll(/<button[^>]* data-value="([^"]*)"[^>]*>([\s\S]*?)<\/button>/g)].map(([, value, text]) => [value, (text ?? '').replace(/<[^>]*>|\s/g, '')]);
    expect(buttons).toEqual([['', 'All3'], ['HTTP', 'HTTP2'], ['Mail', 'Mail1']]);
    expect(examples.match(/<li class="dp-card" data-filter="(HTTP|Mail)">/g)).toHaveLength(3);
    expect(tooling).not.toContain('data-param');
  });

  it('keeps the tables and the samples in Markdown', async () => {
    const markdown = await readDist(fixture, 'examples/README.md');
    expect(markdown).toContain('| Example | What it shows | Part | Packages |');
    expect(markdown).toContain('## The code at a glance');
  });
});
