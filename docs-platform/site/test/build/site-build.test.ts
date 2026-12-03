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

describe('site build over a fixture repository', () => {
  it('builds', () => {
    expect(result.code, result.output).toBe(0);
  });

  it('writes one page per tracked Markdown file at its C3 URL', async () => {
    const files = await listDist(fixture);
    for (const page of ['index.html', 'whats-new-4.0/index.html', 'upgrading/4.0/index.html', 'alpha/index.html', 'alpha/01-first/index.html', 'beta/index.html']) {
      expect(files).toContain(page);
    }
  });

  it('publishes nothing from untracked or private folders', async () => {
    const files = await listDist(fixture);
    expect(files.filter((file) => file.includes('superpowers') || file.includes('plans/') || file.includes('secret'))).toEqual([]);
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

  it('groups the sidebar like docs/README.md and puts unlisted folders into Other', async () => {
    const html = await readDist(fixture, 'beta/index.html');
    expect(html).toContain('Start here');
    expect(html).toContain('Core');
    expect(html).toContain('Other');
    expect(html).toContain('href="/beta/"');
  });

  it('expands only the current package in the sidebar', async () => {
    // whats-new-4.0's prev/next links (Home, upgrading) do not point into alpha, so any alpha page link would come from the sidebar.
    const news = await readDist(fixture, 'whats-new-4.0/index.html');
    expect(news).toContain('href="/alpha/"');
    expect(news).not.toContain('href="/alpha/01-first/"');
    const first = await readDist(fixture, 'alpha/01-first/index.html');
    expect(first).toMatch(/href="\/alpha\/01-first\/"[^>]*aria-current="page"/);
  });
});
