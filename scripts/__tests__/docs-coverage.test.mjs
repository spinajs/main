import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..');
// Only gets shorter: write docs/<name>/README.md, add its row to docs/README.md, then remove the name here.
const WITHOUT_DOCS = ['audit-authn', 'audit-http', 'audit-orm', 'authz-replay', 'principal', 'replay-orm', 'scheduler-http'];

const publicPackages = readdirSync(join(ROOT, 'packages'))
  .filter((name) => {
    const file = join(ROOT, 'packages', name, 'package.json');
    return existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).private !== true;
  })
  .sort();

test('every public package has docs/<name>/README.md', () => {
  assert.deepEqual(
    publicPackages.filter((name) => !existsSync(join(ROOT, 'docs', name, 'README.md'))),
    WITHOUT_DOCS,
  );
});

test('every public package is linked from the first cell of a row in docs/README.md', () => {
  const index = readFileSync(join(ROOT, 'docs', 'README.md'), 'utf8');
  const linked = new Set([...index.matchAll(/^\|[^|]*/gm)].flatMap(([cell]) => [...cell.matchAll(/\]\(([\w-]+)\/README\.md\)/g)].map(([, name]) => name)));
  assert.deepEqual(
    publicPackages.filter((name) => !linked.has(name)),
    WITHOUT_DOCS,
  );
});
