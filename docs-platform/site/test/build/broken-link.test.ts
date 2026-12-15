import { afterAll, describe, expect, it } from 'vitest';
import { FIXTURE_TRACKED } from './fixture-docs.ts';
import { buildSite, createFixture, removeFixture, type SiteFixture } from './fixture.ts';

const fixtures: SiteFixture[] = [];

afterAll(async () => {
  await Promise.all(fixtures.map(removeFixture));
});

describe('a broken internal link or Markdown convention', () => {
  it('fails the build and names the file, line and problem', async () => {
    const fixture = await createFixture({
      ...FIXTURE_TRACKED,
      'docs/beta/README.md': '# Beta\n\nSee [gone](../alpha/02-gone.md).\n',
      'docs/beta/02-bad.md': '# Bad\n\n> [!INFO]\n> x\n',
    });
    fixtures.push(fixture);
    const result = await buildSite(fixture);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain('docs/beta/README.md:3  ../alpha/02-gone.md  docs/alpha/02-gone.md is not a published page');
    expect(result.output).toContain('docs/beta/02-bad.md:3 callout: unknown alert marker [!INFO]');
  });
});
