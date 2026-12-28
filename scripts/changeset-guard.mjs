import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = /^packages\/([^/]+)\/src\//;
const CHANGESET = /^\.changeset\/(?!README\.md$)[^/]+\.md$/;

/** A "private": true package is never published ( .changeset/config.json ignores it ), so its src needs no changeset. */
export function isPrivatePackage(name) {
  try {
    return JSON.parse(readFileSync(new URL(`../packages/${name}/package.json`, import.meta.url), 'utf8')).private === true;
  } catch {
    return false;
  }
}

// Entries are paths or { path, status } with a git name-status letter; a deleted changeset does not count.
export function requiresChangeset(files, privatePackage = isPrivatePackage) {
  const entries = files.map((f) => (typeof f === 'string' ? { path: f, status: 'M' } : f));
  const norm = entries.map((e) => ({ ...e, path: e.path.replace(/\\/g, '/') }));
  const publishedSrc = norm.some((e) => {
    const match = SRC.exec(e.path);
    return match !== null && !privatePackage(match[1]);
  });
  return publishedSrc && !norm.some((e) => e.status !== 'D' && CHANGESET.test(e.path));
}

/**
 * The files that name a private package. Changesets throws when a public one is named next to it, and otherwise never
 * deletes the file, so the release workflow would open version pull requests forever and not publish.
 */
export function namesPrivatePackage(changesets, privateNames) {
  return changesets
    .filter(({ text }) => {
      const frontmatter = /^---\r?\n([\s\S]*?)---/.exec(text)?.[1] ?? '';
      return [...frontmatter.matchAll(/^\s*["']([^"']+)["']\s*:/gm)].some(([, name]) => privateNames.has(name));
    })
    .map(({ file }) => file);
}

function readChangesets() {
  const dir = new URL('../.changeset/', import.meta.url);
  return readdirSync(dir)
    .map((name) => `.changeset/${name}`)
    .filter((file) => CHANGESET.test(file))
    .map((file) => ({ file, text: readFileSync(new URL(`../${file}`, import.meta.url), 'utf8') }));
}

function privatePackageNames() {
  const folders = readdirSync(new URL('../packages/', import.meta.url)).filter(isPrivatePackage);
  return new Set(folders.map((name) => JSON.parse(readFileSync(new URL(`../packages/${name}/package.json`, import.meta.url), 'utf8')).name));
}

function changedFiles(base) {
  const out = execFileSync('git', ['diff', '--name-status', `${base}...HEAD`], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [status, ...paths] = line.split('\t');
      return { status: status[0], path: paths[paths.length - 1] };
    });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // The whole folder, not the diff: a package can turn private after its changeset was merged.
  const wrong = namesPrivatePackage(readChangesets(), privatePackageNames());
  if (wrong.length > 0) {
    console.error(`These changesets name a private package, which is never released. Remove that package from the file, or the file:\n${wrong.join('\n')}`);
    process.exit(1);
  }
  const i = process.argv.indexOf('--base');
  const base = i >= 0 ? process.argv[i + 1] : 'origin/master';
  if (requiresChangeset(changedFiles(base))) {
    console.error('This PR changes packages/*/src but adds no changeset. Run `npx changeset` and commit the generated .changeset/*.md file.');
    process.exit(1);
  }
  console.log('changeset guard: ok');
}
