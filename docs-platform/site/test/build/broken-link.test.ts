import { afterAll, describe, expect, it } from 'vitest';
import { FIXTURE_TRACKED } from './fixture-docs.ts';
import { buildSite, createFixture, removeFixture, type SiteFixture } from './fixture.ts';

const fixtures: SiteFixture[] = [];

afterAll(async () => {
  await Promise.all(fixtures.map(removeFixture));
});

describe('a broken internal link', () => {
  it('fails the build and names the file, line and target', async () => {
    const fixture = await createFixture({ ...FIXTURE_TRACKED, 'docs/beta/README.md': '# Beta\n\nSee [gone](../alpha/02-gone.md).\n' });
    fixtures.push(fixture);
    const result = await buildSite(fixture);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain('docs/beta/README.md:3  ../alpha/02-gone.md  docs/alpha/02-gone.md is not a published page');
  });
});
