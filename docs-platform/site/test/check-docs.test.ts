import { afterEach, describe, expect, it } from 'vitest';
import { checkDocs } from '../src/content/check-docs.ts';
import { createFixture, removeFixture, type SiteFixture } from './build/fixture.ts';

const fixtures: SiteFixture[] = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => removeFixture(fixture)));
});

describe('checkDocs', () => {
  it('lists broken links and broken conventions of tracked pages', async () => {
    const fixture = await createFixture({
      'docs/README.md': '# Docs\n\nSee [missing](nope.md).\n',
      'docs/alpha/README.md': '# `alpha`\n\n> [!INFO]\n> Unknown.\n',
    });
    fixtures.push(fixture);
    expect(await checkDocs(fixture.repoRoot)).toEqual([
      expect.stringMatching(/^docs\/README\.md:3 link nope\.md: /),
      'docs/alpha/README.md:3 callout: unknown alert marker [!INFO]; use NOTE, TIP, IMPORTANT, WARNING or CAUTION',
    ]);
  });

  it('prints nothing for a clean tree', async () => {
    const fixture = await createFixture({ 'docs/README.md': '# Docs\n\n> [!NOTE]\n> Fine.\n' });
    fixtures.push(fixture);
    expect(await checkDocs(fixture.repoRoot)).toEqual([]);
  });
});
