#!/usr/bin/env node
/**
 * Prints, per owner package, the built fragments that hold something an engine step writes although the owner of that
 * step is neither the package itself nor in its dependency closure. Once the owner ships the step as its compiler plugin,
 * such a fragment loses that content: this is the one difference a move may make to a fragment, known before the move.
 * Also prints the fragments with a schema id two types share (SCH005): which type keeps the id follows run order.
 * Run after `npm run build`.
 *
 *   node scripts/compiler-lost-sections.mjs [--packages-dir <dir>]
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_PATH } from './manifest-field.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

const holdsSomething = (value) => (Array.isArray(value) ? value.length > 0 : value !== null && typeof value === 'object' ? Object.values(value).some(holdsSomething) : false);

/** What `fragment` holds at `ref` (`models`, `authz.resources`): the number of entries of a list, 1 for an object that holds any entry, else 0. */
export function sizeAt(fragment, ref) {
  const [section, key] = ref.split('.');
  const value = key === undefined ? fragment[section] : fragment[section]?.[key];
  if (Array.isArray(value)) return value.length;
  return holdsSomething(value) ? 1 : 0;
}

/** One line per owner that is missing, package and non-empty ref; sorted by owner, package, ref. */
export function lostSections(steps, packages) {
  const out = [];
  for (const { name, closure, fragment } of packages) {
    const reachable = new Set([name, ...closure]);
    for (const step of steps) {
      const missing = step.owners.filter((owner) => !reachable.has(owner));
      for (const ref of missing.length > 0 ? (step.writes ?? []) : []) {
        const entries = sizeAt(fragment, ref);
        if (entries > 0) out.push(...missing.map((owner) => ({ owner, step: step.name, package: name, ref, entries })));
      }
    }
  }
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return out.sort((a, b) => order(a.owner, b.owner) || order(a.package, b.package) || order(a.ref, b.ref));
}

export function collisions(packages) {
  return packages.map(({ name, fragment }) => ({ package: name, count: (fragment.diagnostics ?? []).filter((d) => d.code === 'SCH005').length })).filter((c) => c.count > 0);
}

async function main() {
  const at = process.argv.indexOf('--packages-dir');
  const packagesDir = resolve(at === -1 ? join(ROOT, 'packages') : process.argv[at + 1]);
  const { ENGINE_STEPS, dependencyClosure } = await import('@spinajs/compiler');
  const packages = readdirSync(packagesDir)
    .map((dir) => join(packagesDir, dir))
    .filter((dir) => existsSync(join(dir, MANIFEST_PATH)))
    .map((dir) => {
      const name = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name;
      return { name, closure: dependencyClosure(dir, name), fragment: JSON.parse(readFileSync(join(dir, MANIFEST_PATH), 'utf8')) };
    });

  const lost = lostSections(ENGINE_STEPS, packages);
  for (const owner of [...new Set(lost.map((l) => l.owner))]) {
    console.log(`\n${owner}`);
    for (const l of lost.filter((x) => x.owner === owner)) console.log(`  ${l.package}: ${l.ref} (${l.entries}) via ${l.step}`);
  }
  console.log(`\n${lost.length} line(s) in ${packages.length} fragment(s)`);
  for (const c of collisions(packages)) console.log(`SCH005 ${c.package}: ${c.count}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
