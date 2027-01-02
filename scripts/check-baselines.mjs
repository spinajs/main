/**
 * The lint and dependency baselines may only shrink. ESLint and dependency-cruiser accept whatever their baseline
 * lists, so a pull request that regenerates one would hide its own new errors. Counted per package and rule, so
 * moving a file inside its package is fine.
 *
 * Usage:  node scripts/check-baselines.mjs --base origin/v4
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const packageOf = (file) => /^packages\/[^/]+/.exec(file)?.[0] ?? file;

function add(counts, file, rule, count) {
  const key = `${packageOf(file)} ${rule}`;
  counts.set(key, (counts.get(key) ?? 0) + count);
}

export function countSuppressions(suppressions) {
  const counts = new Map();
  for (const [file, rules] of Object.entries(suppressions)) {
    for (const [rule, { count }] of Object.entries(rules)) add(counts, file, rule, count);
  }
  return counts;
}

export function countViolations(violations) {
  const counts = new Map();
  for (const { from, rule } of violations) add(counts, from, rule.name, 1);
  return counts;
}

export function grown(before, after) {
  return [...after].filter(([key, count]) => count > (before.get(key) ?? 0)).map(([key, count]) => `${key}: ${before.get(key) ?? 0} -> ${count}`);
}

const BASELINES = [
  { file: 'eslint-suppressions.json', count: countSuppressions },
  { file: '.dependency-cruiser-known-violations.json', count: countViolations },
];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--base');
  const base = i >= 0 ? process.argv[i + 1] : 'origin/v4';
  const cwd = fileURLToPath(new URL('../', import.meta.url));

  let failed = false;
  for (const { file, count } of BASELINES) {
    const before = JSON.parse(execFileSync('git', ['show', `${base}:${file}`], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
    const after = JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
    const more = grown(count(before), count(after));
    if (more.length === 0) continue;
    failed = true;
    console.error(`${file} grew against ${base}. Fix the new errors instead of adding them:\n  ${more.join('\n  ')}`);
  }
  if (failed) process.exit(1);
  console.log(`baselines: nothing added against ${base}`);
}
