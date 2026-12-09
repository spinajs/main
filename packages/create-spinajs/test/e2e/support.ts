import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATABASES, oneOf, TEMPLATES } from '../../src/options.js';
import type { Database, TemplateName } from '../../src/options.js';
import type { AppPackageJson } from '../../src/package-json.js';

export interface WorkspacePackage {
  name: string;
  version: string;
  dir: string;
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  optionalPeers: Set<string>;
}

interface Manifest {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

export function readWorkspace(packagesDir: string): Map<string, WorkspacePackage> {
  const out = new Map<string, WorkspacePackage>();
  for (const entry of readdirSync(packagesDir)) {
    const file = join(packagesDir, entry, 'package.json');
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
    const optional = Object.entries(pkg.peerDependenciesMeta ?? {}).filter(([, meta]) => meta.optional === true).map(([name]) => name);
    out.set(pkg.name, { name: pkg.name, version: pkg.version, dir: join(packagesDir, entry), dependencies: pkg.dependencies ?? {}, peerDependencies: pkg.peerDependencies ?? {}, optionalPeers: new Set(optional) });
  }
  return out;
}

/** The workspace packages npm installs for `direct`: their dependencies and required peers, transitively. */
export function spinajsClosure(direct: Iterable<string>, workspace: Map<string, WorkspacePackage>): string[] {
  const seen = new Set<string>();
  const queue = [...direct];
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    const pkg = workspace.get(name);
    if (pkg === undefined || seen.has(name)) continue;
    seen.add(name);
    const required = Object.keys(pkg.peerDependencies).filter((peer) => !pkg.optionalPeers.has(peer));
    for (const dep of [...Object.keys(pkg.dependencies), ...required]) {
      if (workspace.has(dep) && !seen.has(dep)) queue.push(dep);
    }
  }
  return [...seen].sort();
}

export const tarballName = (name: string, version: string): string => `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`;

export function workspacePackage(name: string, workspace: Map<string, WorkspacePackage>): WorkspacePackage {
  const pkg = workspace.get(name);
  if (pkg === undefined) throw new Error(`${name} is not a package of this workspace`);
  return pkg;
}

/** npm refuses an override that differs from the app's own spec of a direct dependency, so both name the same tarball. */
export function linkTarballs(pkg: AppPackageJson, closure: string[], tarballDir: string, workspace: Map<string, WorkspacePackage>): AppPackageJson {
  const spec = (name: string) => `file:${join(tarballDir, tarballName(name, workspacePackage(name, workspace).version)).split('\\').join('/')}`;
  const relink = (deps: Record<string, string>) => Object.fromEntries(Object.entries(deps).map(([name, version]) => [name, workspace.has(name) ? spec(name) : version]));
  return { ...pkg, dependencies: relink(pkg.dependencies), devDependencies: relink(pkg.devDependencies), overrides: Object.fromEntries(closure.map((name) => [name, spec(name)])) };
}

export interface TemplateCase {
  template: TemplateName;
  db: Database;
}

export const ALL_CASES: TemplateCase[] = [
  { template: 'api', db: 'none' },
  { template: 'api-orm', db: 'sqlite' },
  { template: 'full', db: 'sqlite' },
];

/** `CREATE_SPINAJS_CASES=api:none,api-orm:sqlite` picks cases; unset runs ALL_CASES. */
export function selectedCases(value: string | undefined): TemplateCase[] {
  if (!value) return ALL_CASES;
  return value.split(',').map((entry) => {
    const [template, db] = entry.trim().split(':');
    return { template: oneOf('template', template, TEMPLATES), db: oneOf('database', db ?? 'none', DATABASES) };
  });
}
