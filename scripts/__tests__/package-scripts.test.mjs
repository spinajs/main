import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

test('every package compiles with the TypeScript of the root build', () => {
  const dir = join(process.cwd(), 'packages');
  const compiler = 'node ../../node_modules/typescript-7/lib/tsc.js ';
  const wrong = readdirSync(dir)
    .filter((name) => existsSync(join(dir, name, 'package.json')))
    .map((name) => [name, JSON.parse(readFileSync(join(dir, name, 'package.json'), 'utf8')).scripts?.compile])
    .filter(([, compile]) => compile !== undefined && !compile.startsWith(compiler));
  assert.deepEqual(wrong, []);
});
