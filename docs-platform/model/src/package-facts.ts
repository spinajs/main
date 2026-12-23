import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { listPackageFolders } from './files.ts';

/** The folder names the docs page, the name is what a reader installs; they differ for some packages. */
export interface PackageRef {
  folder: string;
  name: string;
}

export interface PackageFacts extends PackageRef {
  version: string;
  license?: string | undefined;
  node?: string | undefined;
  moduleType: 'module' | 'commonjs';
  private: boolean;
  /** Workspace packages in `dependencies`, by name. */
  dependsOn: PackageRef[];
  /** Public packages with this one in `dependencies` or `peerDependencies`, by name. */
  usedBy: PackageRef[];
  sourceUrl: string;
  issuesUrl: string;
}

export interface FactsSource {
  repoUrl: string;
  /** Branch, tag or commit the source links open. */
  ref: string;
}

interface Manifest {
  own: Omit<PackageFacts, 'dependsOn' | 'usedBy' | 'sourceUrl' | 'issuesUrl'>;
  dependencies: Set<string>;
  peerDependencies: Set<string>;
}

/** Facts of every tracked package by folder; empty for a repository without `packages/`. */
export async function readPackageFacts(repoRoot: string, source: FactsSource): Promise<Map<string, PackageFacts>> {
  const folders = [...(await listPackageFolders(repoRoot))];
  const manifests = await Promise.all(folders.map((folder) => readManifest(repoRoot, folder)));
  manifests.sort((a, b) => (a.own.name < b.own.name ? -1 : 1));
  const facts = new Map<string, PackageFacts>();
  for (const { own, dependencies } of manifests) {
    facts.set(own.folder, {
      ...own,
      dependsOn: refs(manifests.filter((other) => dependencies.has(other.own.name))),
      usedBy: refs(manifests.filter((other) => !other.own.private && (other.dependencies.has(own.name) || other.peerDependencies.has(own.name)))),
      // Not from `repository.url` and `bugs.url`: they are missing or name another repository in some packages.
      sourceUrl: `${source.repoUrl}/tree/${source.ref}/packages/${own.folder}`,
      issuesUrl: `${source.repoUrl}/issues`,
    });
  }
  return facts;
}

function refs(manifests: readonly Manifest[]): PackageRef[] {
  return manifests.map(({ own }) => ({ folder: own.folder, name: own.name }));
}

async function readManifest(repoRoot: string, folder: string): Promise<Manifest> {
  const json: unknown = JSON.parse(await readFile(join(repoRoot, 'packages', folder, 'package.json'), 'utf8'));
  const manifest = isRecord(json) ? json : {};
  const name = text(manifest.name);
  const version = text(manifest.version);
  if (name === undefined || version === undefined) throw new Error(`packages/${folder}/package.json has no name or no version`);
  return {
    own: {
      folder,
      name,
      version,
      license: text(manifest.license),
      node: isRecord(manifest.engines) ? text(manifest.engines.node) : undefined,
      moduleType: manifest.type === 'module' ? 'module' : 'commonjs',
      private: manifest.private === true,
    },
    dependencies: keys(manifest.dependencies),
    peerDependencies: keys(manifest.peerDependencies),
  };
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function keys(value: unknown): Set<string> {
  return new Set(isRecord(value) ? Object.keys(value) : []);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
