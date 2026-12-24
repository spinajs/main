import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..');
const PAGES = join(ROOT, 'docs', 'compiler', 'diagnostics');
const CODE_CELL = /^\| \[([A-Z]+\d*)\]\(/gm;

function documentedCodes() {
  return new Set([...readFileSync(join(PAGES, 'README.md'), 'utf8').matchAll(CODE_CELL)].map((match) => match[1]));
}

test('every documented code has a page', () => {
  const pages = new Set(readdirSync(PAGES).filter((file) => file !== 'README.md').map((file) => file.replace(/\.md$/, '')));
  const missing = [...documentedCodes()].filter((code) => !pages.has(code));
  assert.deepEqual(missing, []);
});

test('every page belongs to a documented code', () => {
  const codes = documentedCodes();
  const orphans = readdirSync(PAGES).filter((file) => file !== 'README.md' && !codes.has(file.replace(/\.md$/, '')));
  assert.deepEqual(orphans, []);
});

test('every code the compiler emits is documented', () => {
  const codes = documentedCodes();
  const emitted = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      // Codes reach the output through many helpers and through the build's own text lines, so every
      // code-shaped literal and every "<severity> CODE -" line counts; these trees hold no other such literal.
      else if (entry.name.endsWith('.ts'))
        for (const match of readFileSync(path, 'utf8').matchAll(/['"`]([A-Z]{2,5}\d{3})['"`]|\b(?:error|warning|info) ([A-Z]{2,5}\d{3}) -/g)) emitted.add(match[1] ?? match[2]);
    }
  };
  for (const tree of [['compiler', 'src'], ['manifest', 'src'], ['cli', 'src', 'cli']]) walk(join(ROOT, 'packages', ...tree));
  assert.deepEqual([...emitted].filter((code) => !codes.has(code)).sort(), []);
});
