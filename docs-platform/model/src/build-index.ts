import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describeDocFile, GENERAL_PACKAGE, resolveDocLink, routeOf } from './content-rules.ts';
import { listDocFiles, PRIVATE_DOC_DIRS } from './files.ts';
import { packageKinds, type PackageKind } from './index-groups.ts';
import type { DocsIndex, IndexLink, IndexPackage, IndexPage, SourceFile } from './index-types.ts';
import { normalizeNewlines, parseSections } from './markdown-sections.ts';

export type * from './index-types.ts';

const execFileAsync = promisify(execFile);

// listDocFiles already excludes these; the builder refuses them again because a leak publishes private plans.
export const PRIVATE_DOC_FOLDERS: readonly string[] = PRIVATE_DOC_DIRS.map((dir) => `${dir}/`);

export interface BuildIndexInput {
  files: readonly SourceFile[];
  commit: string;
  siteOrigin: string;
  generatedAt: string;
}

export interface RepoIndexOptions {
  siteOrigin: string;
  generatedAt?: string;
}

export function buildDocsIndex(input: BuildIndexInput): DocsIndex {
  const privateFile = input.files.find((file) => PRIVATE_DOC_FOLDERS.some((folder) => file.sourcePath.startsWith(folder)));
  if (privateFile) throw new Error(`Refusing to index private docs file "${privateFile.sourcePath}"`);

  const routed = input.files.map((file) => ({ file, route: routeOf(file.sourcePath) })).sort((a, b) => compareStrings(a.route.id, b.route.id));
  const idBySourcePath = new Map(routed.map(({ route }) => [route.sourcePath, route.id]));

  const pages = routed.map(({ file }): IndexPage => {
    const markdown = normalizeNewlines(file.markdown);
    const parsed = parseSections(markdown);
    const info = describeDocFile(file.sourcePath, parsed.titleSource);
    return {
      ...info,
      markdown,
      sections: parsed.sections.map((section) => (section.depth === 0 ? { ...section, heading: info.title } : section)),
      codeBlocks: parsed.codeBlocks,
      links: resolveLinks(info.sourcePath, parsed.linkUrls, idBySourcePath),
      ...(parsed.pageStatus ? { status: parsed.pageStatus } : {}),
    };
  });

  return {
    version: 1,
    commit: input.commit,
    generatedAt: input.generatedAt,
    siteOrigin: input.siteOrigin.replace(/\/+$/, ''),
    packages: summarizePackages(pages, packageKinds(input.files.find((file) => file.sourcePath === 'README.md')?.markdown ?? '')),
    pages,
  };
}

export async function readDocSources(repoRoot: string): Promise<SourceFile[]> {
  const sourcePaths = await listDocFiles(repoRoot);
  return Promise.all(
    sourcePaths.map(async (sourcePath) => ({ sourcePath, markdown: await readFile(join(repoRoot, 'docs', sourcePath), 'utf8') })),
  );
}

export async function buildDocsIndexFromRepo(repoRoot: string, options: RepoIndexOptions): Promise<DocsIndex> {
  const files = await readDocSources(repoRoot);
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot });
  return buildDocsIndex({
    files,
    commit: stdout.trim(),
    siteOrigin: options.siteOrigin,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
  });
}

function resolveLinks(from: string, urls: readonly string[], idBySourcePath: ReadonlyMap<string, string>): IndexLink[] {
  const links = new Map<string, IndexLink>();
  for (const url of urls) {
    const target = resolveDocLink(from, url);
    let targetId: string | undefined;
    let anchor: string | undefined;
    if (target.kind === 'doc') {
      targetId = idBySourcePath.get(target.sourcePath);
      anchor = target.anchor;
    } else if (target.kind === 'anchor') {
      targetId = idBySourcePath.get(from);
      anchor = target.anchor;
    }
    if (targetId === undefined) continue;
    links.set(`${targetId}#${anchor ?? ''}`, { targetId, ...(anchor ? { anchor } : {}) });
  }
  return [...links.values()];
}

function summarizePackages(pages: readonly IndexPage[], kinds: ReadonlyMap<string, PackageKind>): IndexPackage[] {
  const byPackage = new Map<string, IndexPage[]>();
  for (const page of pages) {
    const members = byPackage.get(page.package);
    if (members) members.push(page);
    else byPackage.set(page.package, [page]);
  }
  return [...byPackage.entries()]
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([name, members]) => {
      const landingId = name === GENERAL_PACKAGE ? 'index' : name;
      const landing = members.find((page) => page.id === landingId);
      const kind = kinds.get(name);
      return {
        package: name,
        title: landing?.title ?? name,
        url: landing?.url ?? (name === GENERAL_PACKAGE ? '/' : `/${name}/`),
        pageCount: members.length,
        ...(kind === undefined ? {} : { kind }),
      };
    });
}

function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
