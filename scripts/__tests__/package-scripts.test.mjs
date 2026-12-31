import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

test('no package script starts tsc directly: that is TypeScript 5.9, the root build uses typescript-7', () => {
  const dir = join(process.cwd(), 'packages');
  const wrong = readdirSync(dir)
    .filter((name) => existsSync(join(dir, name, 'package.json')))
    .flatMap((name) => Object.entries(JSON.parse(readFileSync(join(dir, name, 'package.json'), 'utf8')).scripts ?? {}).map(([script, line]) => `${name} ${script}: ${line}`))
    .filter((entry) => /\stsc(\s|$)/.test(entry));
  assert.deepEqual(wrong, []);
});
