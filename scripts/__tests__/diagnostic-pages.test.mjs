import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..');
const PAGES = join(ROOT, 'docs', 'compiler', 'diagnostics');
const CODE_CELL = /^\|\s*\[?`?([A-Z]{2,5}\d{3})`?\]?/;
// Prefixes whose pages later branches of lane dc write; dc-54 empties it.
const PENDING = new Set(['CFG', 'BLD', 'ORM', 'SCH', 'SOCK', 'AUTHZ', 'WF', 'SQL', 'CMP', 'CLI', 'TYP', 'TEN']);

function firstTableCodes(markdown, heading) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(heading));
  const codes = [];
  let inTable = false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('|')) inTable = true;
    else if (inTable) break;
    const code = CODE_CELL.exec(line)?.[1];
    if (code) codes.push(code);
  }
  return codes;
}

function documentedCodes() {
  const doctor = readFileSync(join(ROOT, 'docs', 'compiler', 'doctor.md'), 'utf8');
  const compiler = readFileSync(join(ROOT, 'docs', 'compiler', 'README.md'), 'utf8');
  return new Set([...firstTableCodes(doctor, '## Rules'), ...firstTableCodes(compiler, '## Diagnostics')]);
}

const prefixOf = (code) => code.replace(/\d+$/, '');

test('every documented code has a page, except prefixes still pending', () => {
  const pages = new Set(readdirSync(PAGES).filter((file) => file !== 'README.md').map((file) => file.replace(/\.md$/, '')));
  const missing = [...documentedCodes()].filter((code) => !pages.has(code) && !PENDING.has(prefixOf(code)));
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
