#!/usr/bin/env node
/**
 * Prints the test suites that a pull request needs: package folders separated by commas, `all`, or an empty line.
 *
 *   node scripts/affected.mjs --base <ref>
 *
 * Packages in scripts/coverage/local-only.json never run on CI and are left out. Not seen: a suite that reads files of
 * another package, or of docs/, by path. The full run after a merge into v4 covers those.
 */
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flagValue, selectPackages } from './test-all.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
// Static imports only at the start of a line: error messages and generated code quote import statements too.
const IMPORT = /(?:^(?:(?:import|export|\})[^'"\n]*\bfrom|import)\s+|\bimport\(\s*)['"](@spinajs\/[a-z0-9-]+)/gm;
// No package suite reads these; other workflows or the analysis job check them.
const NO_SUITE = /^[^/]+\.md$|^packages\/[^/]+\/[^/]+\.md$|^(?:docs|docs-platform|\.changeset|\.claude|\.githooks|\.vscode|scripts\/__tests__|scripts\/lint-rules)\/|^\.github\/(?!workflows\/build\.yml$)|^(?:eslint|knip|\.dependency-cruiser)[^/]*$|^\.(?:gitignore|graphifyignore)$/;

/**
 * `packages` maps a folder to the folders it uses in `src` and in `test`. A change reaches every package that uses it in
 * `src`, also through others, and the tests that use one of those.
 */
export function affected(files, packages) {
  const code = new Set();
  const own = new Set();
  for (const file of files.filter((name) => !NO_SUITE.test(name))) {
    const [, name, rest] = /^packages\/([^/]+)\/(.+)$/.exec(file) ?? [];
    if (name === undefined) return 'all';
    (rest.startsWith('test/') ? own : code).add(name);
  }
  const usersOf = (name, kind) => Object.keys(packages).filter((user) => packages[user][kind].includes(name));
  // A Set also visits what is added to it during the loop.
  for (const name of code) for (const user of usersOf(name, 'src')) code.add(user);
  const tests = [...code].flatMap((name) => usersOf(name, 'test'));
  return [...new Set([...code, ...own, ...tests])].filter((name) => name in packages).sort();
}

/** What the lock file says about packages from the registry; the rest of it repeats our own package.json files. */
export function thirdParty(lock) {
  return JSON.stringify(Object.entries(lock.packages).filter(([path, entry]) => path.includes('node_modules/') && !entry.link));
}

/** The `@spinajs/*` packages that a source text imports. */
export const importsOf = (text) => [...text.matchAll(IMPORT)].map((match) => match[1]);

export function loadPackages(root = ROOT) {
  const folders = selectPackages({ ci: false, root });
  const manifests = folders.map((folder) => JSON.parse(readFileSync(join(root, 'packages', folder, 'package.json'), 'utf8')));
  const folderOf = new Map(manifests.map((manifest, i) => [manifest.name, folders[i]]));
  // Imports count besides package.json: some packages use a sibling that they do not declare.
  const imports = (folder, kind) => globSync(`packages/${folder}/${kind}/**/*.{ts,tsx,mjs}`, { cwd: root }).flatMap((file) => importsOf(readFileSync(join(root, file), 'utf8')));
  const uses = (folder, kind, ...declared) => {
    const names = [...declared.flatMap((group) => Object.keys(group ?? {})), ...imports(folder, kind)];
    return [...new Set(names.map((name) => folderOf.get(name)))].filter((name) => name !== undefined && name !== folder);
  };
  return Object.fromEntries(
    folders.map((folder, i) => {
      const { dependencies, devDependencies, optionalDependencies, peerDependencies } = manifests[i];
      return [folder, { src: uses(folder, 'src', dependencies, optionalDependencies, peerDependencies), test: uses(folder, 'test', devDependencies) }];
    }),
  );
}

function main() {
  const base = flagValue(process.argv, '--base');
  if (base === undefined) {
    console.error('--base needs a git ref');
    process.exit(2);
  }
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
  const from = git('merge-base', base, 'HEAD').trim();
  const lockAt = (ref) => thirdParty(JSON.parse(git('show', `${ref}:package-lock.json`)));
  const files = git('diff', '--name-only', '--no-renames', from, 'HEAD').split('\n').filter(Boolean);
  const sameLock = files.includes('package-lock.json') && lockAt(from) === lockAt('HEAD');
  const result = affected(sameLock ? files.filter((file) => file !== 'package-lock.json') : files, loadPackages());
  const runsOnCi = new Set(selectPackages({ ci: true }));
  console.log(result === 'all' ? result : result.filter((name) => runsOnCi.has(name)).join(','));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
