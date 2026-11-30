import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COPIED_HELPERS, blobId, findCopyDrift } from '../check-copied-helpers.mjs';

const SCRIPT = fileURLToPath(new URL('../check-copied-helpers.mjs', import.meta.url));
const HELPERS = [{ name: 'helper', files: ['src/helper.ts', 'test/helper.test.ts'], packages: ['a', 'b', 'c'] }];

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'check-copied-helpers-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function copies(packages, src = 'export const x = 1;\n', spec = "it('x', () => {});\n") {
  return Object.fromEntries(packages.flatMap((p) => [[`packages/${p}/src/helper.ts`, src], [`packages/${p}/test/helper.test.ts`, spec]]));
}

function check(files) {
  const root = tree(files);
  try {
    return findCopyDrift(root, HELPERS);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('the blob id is the one git hash-object prints', () => {
  assert.equal(blobId(Buffer.from('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('a CRLF checkout of a copy has the blob id of its LF form', () => {
  assert.equal(blobId(Buffer.from('hello\r\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('identical copies pass', () => {
  for (const result of check(copies(['a', 'b', 'c']))) {
    assert.deepEqual(result.differing, []);
    assert.deepEqual(result.missing, []);
    assert.equal(result.copies.length, 3);
  }
});

test('one changed byte fails and names the package', () => {
  const files = copies(['a', 'b', 'c']);
  files['packages/b/src/helper.ts'] = 'export const x = 2;\n';
  const [src, spec] = check(files);
  assert.deepEqual(src.differing, ['b']);
  assert.deepEqual(spec.differing, []);
});

test('a listed package without a copy fails and is named', () => {
  const files = copies(['a', 'b', 'c']);
  delete files['packages/c/test/helper.test.ts'];
  const [src, spec] = check(files);
  assert.deepEqual(src.missing, []);
  assert.deepEqual(spec.missing, ['c']);
});

test('a package outside the list without a copy is ignored', () => {
  const results = check({ ...copies(['a', 'b', 'c']), 'packages/d/src/other.ts': 'export {};\n' });
  for (const result of results) {
    assert.deepEqual(result.copies.map((copy) => copy.folder), ['a', 'b', 'c']);
    assert.deepEqual(result.missing, []);
  }
});

test('a package outside the list that carries a different copy is named', () => {
  const [src] = check({ ...copies(['a', 'b', 'c']), 'packages/d/src/helper.ts': 'export const x = 0;\n' });
  assert.deepEqual(src.differing, ['d']);
  assert.equal(src.copies.find((copy) => copy.folder === 'd').listed, false);
});

test('the command exits 0 on identical copies and 1 with a diff hint on a differing one', () => {
  const [helper] = COPIED_HELPERS;
  const [first, second] = helper.packages;
  const files = Object.fromEntries(helper.packages.flatMap((p) => helper.files.map((file) => [`packages/${p}/${file}`, `${file}\n`])));
  const root = tree(files);
  const run = () => execFileSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8', stdio: 'pipe' });
  try {
    assert.match(run(), /identical/);
    writeFileSync(join(root, 'packages', first, helper.files[0]), 'changed\n');
    assert.throws(run, (error) => {
      assert.equal(error.status, 1);
      assert.match(error.stderr, new RegExp(`packages/${first}/${helper.files[0]} differs from the other copies`));
      assert.match(error.stderr, new RegExp(`git diff --no-index packages/${second}/${helper.files[0]} packages/${first}/${helper.files[0]}`));
      return true;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
