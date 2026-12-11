import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

export const SELF_PACKAGE = '@spinajs/docs-mcp';

export interface InstalledSpinajs {
  projectDir: string;
  versions: ReadonlyMap<string, string>;
}

export type VersionMatch =
  | { kind: 'unknown' }
  | { kind: 'match'; installed: string; projectDir: string }
  | { kind: 'mismatch'; installed: string; docs: string; projectDir: string };

/** <project>/node_modules/@spinajs/docs-mcp -> <project>; undefined when not installed from npm. */
export function installRootOf(packageRoot: string): string | undefined {
  const scopeDir = dirname(resolve(packageRoot));
  const modulesDir = dirname(scopeDir);
  return basename(scopeDir) === '@spinajs' && basename(modulesDir) === 'node_modules' ? dirname(modulesDir) : undefined;
}

export function projectCandidates(input: {
  flag?: string;
  packageRoot: string;
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
}): string[] {
  const raw = [input.flag, installRootOf(input.packageRoot), input.env['CLAUDE_PROJECT_DIR'], input.cwd];
  const list: string[] = [];
  for (const value of raw) {
    if (value === undefined || value.trim() === '') continue;
    const dir = resolve(value);
    if (!list.includes(dir)) list.push(dir);
  }
  return list;
}

// Same walk as Node's module resolution: the nearest node_modules/@spinajs that holds framework packages wins.
export async function findProjectSpinajs(candidates: readonly string[], options: { boundary?: string } = {}): Promise<InstalledSpinajs | undefined> {
  const boundary = options.boundary === undefined ? undefined : resolve(options.boundary);
  for (const candidate of candidates) {
    for (let dir = resolve(candidate); ; dir = dirname(dir)) {
      const versions = await readScope(join(dir, 'node_modules', '@spinajs'));
      if (versions.size > 0) return { projectDir: dir, versions };
      if (dir === boundary || dirname(dir) === dir) break;
    }
  }
  return undefined;
}

async function readScope(scopeDir: string): Promise<Map<string, string>> {
  const versions = new Map<string, string>();
  const entries = await readdir(scopeDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const name = `@spinajs/${entry.name}`;
    if (name === SELF_PACKAGE || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
    const version = await readVersion(join(scopeDir, entry.name, 'package.json'));
    if (version !== undefined) versions.set(name, version);
  }
  return versions;
}

async function readVersion(path: string): Promise<string | undefined> {
  try {
    const manifest: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (typeof manifest === 'object' && manifest !== null && 'version' in manifest && typeof manifest.version === 'string') return manifest.version;
  } catch {
    // An unreadable package.json is not a SpinaJS install.
  }
  return undefined;
}

type Triple = readonly [number, number, number];
const SEMVER = /^(\d+)\.(\d+)\.(\d+)/;

function parse(version: string): Triple | undefined {
  const match = SEMVER.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

// Docs match on major.minor, and a framework release may have no docs-mcp release of the same patch.
export function docsRange(installed: string): string {
  const triple = parse(installed);
  return triple === undefined ? installed : `~${String(triple[0])}.${String(triple[1])}`;
}

function compare(a: Triple, b: Triple): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function compareDocsVersion(docsVersion: string, project: InstalledSpinajs | undefined): VersionMatch {
  const docs = parse(docsVersion);
  if (project === undefined || docs === undefined) return { kind: 'unknown' };
  let highest: { text: string; triple: Triple } | undefined;
  for (const text of project.versions.values()) {
    const triple = parse(text);
    if (triple !== undefined && (highest === undefined || compare(triple, highest.triple) > 0)) highest = { text, triple };
  }
  if (highest === undefined) return { kind: 'unknown' };
  const same = highest.triple[0] === docs[0] && highest.triple[1] === docs[1];
  return same
    ? { kind: 'match', installed: highest.text, projectDir: project.projectDir }
    : { kind: 'mismatch', installed: highest.text, docs: docsVersion, projectDir: project.projectDir };
}
