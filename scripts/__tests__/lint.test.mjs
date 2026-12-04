import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LINT_GROUPS, lintCommands } from '../lint.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('the first run ignores exactly the packages the other runs lint', () => {
  const [first, ...rest] = lintCommands([]);
  assert.deepEqual(first.slice(2), LINT_GROUPS.flatMap((g) => ['--ignore-pattern', `packages/${g}*`]));
  assert.deepEqual(
    rest.map((args) => args.slice(2)),
    LINT_GROUPS.map((g) => [`packages/${g}*/**`]),
  );
});

test('every run gets the flags lint was called with', () => {
  for (const args of lintCommands(['--cache', '--prune-suppressions'])) {
    assert.deepEqual(args.slice(0, 4), ['--max-old-space-size=8192', 'node_modules/eslint/bin/eslint.js', '--cache', '--prune-suppressions']);
  }
});

test('named files or patterns are linted by one process with the arguments unchanged', () => {
  const eslint = ['--max-old-space-size=8192', 'node_modules/eslint/bin/eslint.js'];
  assert.deepEqual(lintCommands(['--cache', 'packages/orm']), [[...eslint, '--cache', 'packages/orm']]);
  assert.deepEqual(lintCommands(['--format', 'json', 'packages/orm/src/**']), [[...eslint, '--format', 'json', 'packages/orm/src/**']]);
});

test('a flag value is not taken for a file name', () => {
  assert.equal(lintCommands(['--format', 'json', '--cache-location', '.eslintcache', '--rule', '{"complexity":0}']).length, LINT_GROUPS.length + 1);
});

test('no package of this repository is linted by two runs, and every run lints one', () => {
  const grouped = LINT_GROUPS.map((g) => globSync(`packages/${g}*`, { cwd: root }));
  const linted = grouped.flat();
  assert.equal(new Set(linted).size, linted.length);
  for (const [i, packages] of grouped.entries()) assert.ok(packages.length > 0, `group ${LINT_GROUPS[i]} matches no package`);
  assert.ok(readdirSync(join(root, 'packages')).length > linted.length, 'the first run lints no package');
});
