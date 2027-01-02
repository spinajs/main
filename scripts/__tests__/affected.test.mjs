import assert from 'node:assert/strict';
import { test } from 'node:test';
import { affected, importsOf, loadPackages, thirdParty } from '../affected.mjs';

// di <- orm <- users, di <- log; http uses orm only in its tests, mail uses http only in its tests.
const PACKAGES = {
  di: { src: [], test: [] },
  http: { src: [], test: ['orm'] },
  log: { src: ['di'], test: [] },
  mail: { src: [], test: ['http'] },
  orm: { src: ['di'], test: [] },
  users: { src: ['orm'], test: [] },
};

test('a source change reaches direct and indirect users, and tests that use one of them', () => {
  assert.deepEqual(affected(['packages/di/src/index.ts'], PACKAGES), ['di', 'http', 'log', 'orm', 'users']);
});

test('a package that uses the change only in tests passes it on to nobody', () => {
  assert.deepEqual(affected(['packages/orm/package.json'], PACKAGES), ['http', 'orm', 'users']);
});

test('a test change reaches only its own package', () => {
  assert.deepEqual(affected(['packages/orm/test/a.test.ts'], PACKAGES), ['orm']);
});

test('docs, changesets, lint files and other workflows need no suite', () => {
  const files = ['README.md', 'docs/orm/README.md', 'packages/orm/README.md', '.changeset/a.md', 'eslint.config.mjs', 'eslint-suppressions.json', 'scripts/lint-rules/a.mjs', '.github/workflows/codeql.yml'];
  assert.deepEqual(affected(files, PACKAGES), []);
});

test('markdown below the top of a package is code: create-spinajs ships templates', () => {
  assert.deepEqual(affected(['packages/mail/templates/base/AGENTS.md'], PACKAGES), ['mail']);
});

test('any other file runs everything', () => {
  for (const file of ['tsconfig.json', 'package.json', 'package-lock.json', 'scripts/test-all.mjs', 'fixtures/next-app/package.json', '.github/workflows/build.yml', 'new-folder/a.ts']) {
    assert.equal(affected(['packages/orm/test/a.test.ts', file], PACKAGES), 'all', file);
  }
});

test('a removed package is skipped', () => {
  assert.deepEqual(affected(['packages/gone/src/index.ts'], PACKAGES), []);
});

test('only entries from the registry count as a lock file change', () => {
  const lock = (version, own) => ({ packages: { '': {}, 'packages/orm': { version: own }, 'node_modules/@spinajs/orm': { link: true }, 'node_modules/chai': { version }, 'packages/orm/node_modules/pg': { version: '8.0.0' } } });
  assert.equal(thirdParty(lock('5.0.0', '1.0.0')), thirdParty(lock('5.0.0', '2.0.0')));
  assert.notEqual(thirdParty(lock('5.0.0', '1.0.0')), thirdParty(lock('5.0.1', '1.0.0')));
});

test('reads import statements, not text that quotes one', () => {
  const source = ["export const NAME = '@spinajs/g';", "import '@spinajs/a';", "import type { B } from '@spinajs/b/sub';", 'import {', '  C,', "} from '@spinajs/c';", "export * from '@spinajs/d';", "  const e = await import('@spinajs/e');", "  throw new Error(`add import '@spinajs/f'`);"].join('\n');
  assert.deepEqual(importsOf(source), ['@spinajs/a', '@spinajs/b', '@spinajs/c', '@spinajs/d', '@spinajs/e']);
});

test('the real packages: orm uses di, and almost every package depends on di', () => {
  const packages = loadPackages();
  assert.ok(packages.orm.src.includes('di'));
  const reached = affected(['packages/di/src/index.ts'], packages);
  assert.ok(reached.length > Object.keys(packages).length / 2, `${reached.length} packages`);
});
