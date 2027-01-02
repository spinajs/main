import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise } from 'dependency-cruiser';
import layers from '../package-layers.cjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** The broken rule of each import, in a tree with nothing else. */
async function broken(imports) {
  const baseDir = mkdtempSync(join(tmpdir(), 'layers-'));
  const write = (file, text) => {
    mkdirSync(dirname(join(baseDir, file)), { recursive: true });
    writeFileSync(join(baseDir, file), text);
  };
  try {
    imports.forEach(([from, to]) => {
      write(`packages/${to}/lib/index.js`, 'export const x = 1;\n');
      write(`packages/${from}`, `import { x } from '${'../'.repeat(from.split('/').length - 1)}${to}/lib/index.js';\nexport const y = x;\n`);
    });
    const { output } = await cruise(['packages'], { baseDir, ruleSet: { forbidden: layers.layerRules() }, validate: true, tsPreCompilationDeps: true });
    return output.summary.violations.map(({ rule, from, to }) => `${rule.name}: ${from} -> ${to.split('/')[1]}`).sort();
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
}

test('a package imports its own layer and the ones under it, and no vendor', async () => {
  assert.deepEqual(
    await broken([
      ['authz/src/good.ts', 'orm'],
      ['authz-orm/src/good.ts', 'authz'],
      ['testing-orm/src/good.ts', 'orm-sqlite'],
      ['orm/src/bad.ts', 'authz'],
      ['users/src/bad.ts', 'orm-sqlite'],
    ]),
    ['layer-core: packages/orm/src/bad.ts -> authz', 'vendor-chosen-by-app: packages/users/src/bad.ts -> orm-sqlite'],
  );
});

test('a file of OLD_IMPORTS may import only what it lists', async () => {
  assert.deepEqual(await broken([['electron/src/ipc-bridge.ts', 'authz']]), []);
  assert.deepEqual(await broken([['electron/src/ipc-bridge.ts', 'users']]), ['layer-old-import: packages/electron/src/ipc-bridge.ts -> users']);
});

test('every package has one layer, and a new one must be placed', () => {
  assert.doesNotThrow(layers.layerRules);
  assert.throws(() => layers.layerOf('brand-new'), /packages\/brand-new is in no layer/);
});

test('OLD_IMPORTS holds no repaired import', () => {
  const nameOf = (folder) => JSON.parse(readFileSync(join(root, 'packages', folder, 'package.json'), 'utf8')).name;
  const repaired = Object.entries(layers.OLD_IMPORTS).flatMap(([file, allowed]) => {
    const text = readFileSync(join(root, file), 'utf8');
    const isImported = (folder) => [`'${nameOf(folder)}'`, `'${nameOf(folder)}/`].some((start) => text.includes(start));
    return allowed.filter((folder) => !isImported(folder)).map((folder) => `${file} -> ${folder}`);
  });
  assert.deepEqual(repaired, []);
});
