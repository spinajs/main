import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..');
const pages = readdirSync(join(ROOT, 'docs')).filter((name) => /^whats-new-\d+\.\d+\.md$/.test(name));

/** The page that must exist at a version. None before 4.0.0, for which there is no page, and for a prerelease. */
function pageFor(version) {
  const [, major, minor] = /^(\d+)\.(\d+)\.\d+$/.exec(version) ?? [];
  return Number(major) >= 4 ? `whats-new-${major}.${minor}.md` : undefined;
}

test('a minor needs a page of its own, a patch and a prerelease do not', () => {
  assert.deepEqual(['3.0.23', '4.0.0-rc.1', '4.0.0', '4.0.7', '4.1.0', '5.0.0'].map(pageFor), [undefined, undefined, 'whats-new-4.0.md', 'whats-new-4.0.md', 'whats-new-4.1.md', 'whats-new-5.0.md']);
});

test("the minor in package.json has its What's new page", () => {
  // All public packages share one version.
  const { version } = JSON.parse(readFileSync(join(ROOT, 'packages', 'di', 'package.json'), 'utf8'));
  const page = pageFor(version);
  assert.ok(page === undefined || pages.includes(page), `the packages are at ${version}: write docs/${page}, see "What's new page" in .claude/skills/update-docs/style-guide.md`);
});

test("no What's new page says that its release is not on npm yet", () => {
  // The label of the page says "(next)" and changes by itself; a sentence would stay after the release.
  assert.deepEqual(
    pages.filter((page) => /not on npm yet/i.test(readFileSync(join(ROOT, 'docs', page), 'utf8'))),
    [],
  );
});

test("docs/README.md lists every What's new page, newest first", () => {
  const [, section = ''] = readFileSync(join(ROOT, 'docs', 'README.md'), 'utf8').split(/^## What's new\s*$/m);
  const listed = [...section.split(/^## /m)[0].matchAll(/^- \[[^\]]+\]\((whats-new-[\d.]+\.md)\)/gm)].map(([, page]) => page);
  assert.deepEqual(
    listed,
    pages.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })),
  );
});
