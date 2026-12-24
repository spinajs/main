import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDocs } from '../src/content/check-docs.ts';
import { createFixture, readDesignTree, removeFixture, type SiteFixture } from './build/fixture.ts';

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

  it('checks the Kind column of the package tables in docs/README.md only', async () => {
    const table = '| Package | Kind | What it does |\n| --- | --- | --- |\n| [alpha](alpha/README.md) |  | A. |\n| [beta](beta/README.md) | Plugin | B. |\n';
    const fixture = await createFixture({
      'docs/README.md': `# Docs\n\n${table}`,
      'docs/alpha/README.md': '# `alpha`\n',
      'docs/beta/README.md': `# \`beta\`\n\n${table.replaceAll('(alpha/', '(../alpha/').replaceAll('(beta/', '(')}`,
    });
    fixtures.push(fixture);
    expect(await checkDocs(fixture.repoRoot)).toEqual([
      'docs/README.md:5 kind: package row has no Kind',
      'docs/README.md:6 kind: unknown kind "Plugin"; use Core, Driver, Integration, Tooling, Contracts or Example',
    ]);
  });

  it('wants a text and links under each heading of "Start here"', async () => {
    const fixture = await createFixture({ 'docs/README.md': '# Docs\n\n## Start here\n\n### Empty\n\nText.\n\n### Fine\n\nText.\n\n- [Docs](README.md)\n\n## Core\n\n### Other\n' });
    fixtures.push(fixture);
    expect(await checkDocs(fixture.repoRoot)).toEqual(['docs/README.md:5 start-group: "Empty" needs a paragraph and a list of links to pages in docs/']);
  });

  it('checks the README of a package folder, not of a guide folder', async () => {
    const readme = '# Title\n\n## Quick start\n\n## Install\n';
    const fixture = await createFixture({ 'docs/README.md': '# Docs\n', 'docs/alpha/README.md': readme, 'docs/examples/README.md': readme, 'packages/alpha/package.json': '{}' });
    fixtures.push(fixture);
    expect(await checkDocs(fixture.repoRoot)).toEqual(['docs/alpha/README.md:5 section-order: "Install" must come before "Quick start"']);
  });

  it('prints nothing for a clean tree', async () => {
    const fixture = await createFixture({ 'docs/README.md': '# Docs\n\n> [!NOTE]\n> Fine.\n' });
    fixtures.push(fixture);
    expect(await checkDocs(fixture.repoRoot)).toEqual([]);
  });

  it('prints nothing for the design fixture', async () => {
    const fixture = await createFixture(await readDesignTree());
    fixtures.push(fixture);
    expect(await checkDocs(fixture.repoRoot)).toEqual([]);
  });

  it('reads the docs of DOCS_REPO_ROOT when run as a script', { timeout: 30_000 }, async () => {
    const fixture = await createFixture({ 'docs/README.md': '# Docs\n\nSee [missing](nope.md).\n' });
    fixtures.push(fixture);
    const script = fileURLToPath(new URL('../scripts/check-docs.ts', import.meta.url));
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, DOCS_REPO_ROOT: fixture.repoRoot } });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/^docs\/README\.md:3 link nope\.md: .*\n$/);
  });
});
