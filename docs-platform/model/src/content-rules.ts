import GithubSlugger from 'github-slugger';
import type { Nodes, Root } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { toString } from 'mdast-util-to-string';
import { gfm } from 'micromark-extension-gfm';
import { EXIT, visit } from 'unist-util-visit';

export type Slugger = GithubSlugger;

export interface DocFileInfo {
  sourcePath: string;
  id: string;
  url: string;
  rawUrl: string;
  package: string;
  title: string;
}

export type DocRoute = Omit<DocFileInfo, 'title'>;

export const GENERAL_PACKAGE = 'general';

/** The id of `docs/README.md`, served at `/docs/`: `/` is for the product page. */
export const HOME_ID = 'docs';

const INDEX_FILE = 'README.md';
const MARKDOWN_EXTENSION = '.md';
const NUMBER_PREFIX = /^\d+-/;

export function parseMarkdown(markdown: string): Root {
  return fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
}

export function routeOf(sourcePath: string): DocRoute {
  const folders = sourcePath.split('/');
  const fileName = folders.pop();
  if (fileName?.endsWith(MARKDOWN_EXTENSION) !== true || folders.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error(`Not a Markdown path relative to docs/: ${sourcePath}`);
  }
  const idSegments = fileName === INDEX_FILE ? folders : [...folders, fileName.slice(0, -MARKDOWN_EXTENSION.length)];
  const id = idSegments.length === 0 ? HOME_ID : idSegments.join('/');
  return {
    sourcePath,
    id,
    url: `/${id}/`,
    rawUrl: `/${sourcePath}`,
    package: folders[0] ?? GENERAL_PACKAGE,
  };
}

export function describeDocFile(sourcePath: string, markdown: string): DocFileInfo {
  const route = routeOf(sourcePath);
  return { ...route, title: firstAtxTitle(markdown) ?? fallbackTitle(sourcePath) };
}

export function slugifyHeading(text: string, slugger: Slugger): string {
  return slugger.slug(text);
}

export function headingSlugs(markdown: string): string[] {
  const slugger = new GithubSlugger();
  const slugs: string[] = [];
  visit(parseMarkdown(markdown), 'heading', (node) => {
    slugs.push(slugifyHeading(toString(node), slugger));
  });
  return slugs;
}

function firstAtxTitle(markdown: string): string | undefined {
  let title: string | undefined;
  visit(parseMarkdown(markdown), 'heading', (node) => {
    const start = node.position?.start.offset;
    // C3 names ATX headings only; a setext H1 starts with its text, not with '#'.
    if (node.depth !== 1 || start === undefined || markdown[start] !== '#') return undefined;
    title = toString(node).trim();
    return EXIT;
  });
  return title === '' ? undefined : title;
}

function fallbackTitle(sourcePath: string): string {
  const segments = sourcePath.split('/');
  const fileName = segments.at(-1) ?? sourcePath;
  if (fileName === INDEX_FILE) return segments.at(-2) ?? 'Home';
  const stem = fileName.slice(0, -MARKDOWN_EXTENSION.length);
  return stem.replace(NUMBER_PREFIX, '') || stem;
}

export interface LinkOccurrence {
  kind: 'link' | 'image' | 'definition';
  url: string;
  line: number;
  urlRange: [number, number] | undefined;
}

export type DocLinkTarget =
  | { kind: 'external' }
  | { kind: 'anchor'; anchor: string }
  | { kind: 'doc'; sourcePath: string; anchor: string | undefined }
  | { kind: 'repo'; repoPath: string; fragment: string | undefined }
  | { kind: 'invalid'; reason: string };

const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i;

export function collectLinks(markdown: string): LinkOccurrence[] {
  const found: LinkOccurrence[] = [];
  visit(parseMarkdown(markdown), (node: Nodes) => {
    if (node.type !== 'link' && node.type !== 'image' && node.type !== 'definition') return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const source = markdown.slice(start, end);
    // Autolinks and GFM literal links have no destination syntax; they are absolute URLs anyway.
    const marker = node.type === 'definition' ? source.indexOf(']:') : source.lastIndexOf('](');
    if (marker === -1) return;
    found.push({ kind: node.type, url: node.url, line: node.position?.start.line ?? 0, urlRange: locate(source, marker + 2, node.url, start) });
  });
  return found;
}

export function resolveDocLink(fromSourcePath: string, href: string): DocLinkTarget {
  if (URL_SCHEME.test(href) || href.startsWith('/')) return { kind: 'external' };
  const hashAt = href.indexOf('#');
  const path = hashAt === -1 ? href : href.slice(0, hashAt);
  const fragment = hashAt === -1 || hashAt === href.length - 1 ? undefined : safeDecode(href.slice(hashAt + 1));
  if (path === '') return fragment === undefined ? { kind: 'invalid', reason: 'empty link' } : { kind: 'anchor', anchor: fragment };
  const resolved = normalizeSegments(['docs', ...fromSourcePath.split('/').slice(0, -1), ...safeDecode(path).split('/')]);
  if (resolved === undefined) return { kind: 'invalid', reason: 'leaves the repository' };
  const inDocs = resolved[0] === 'docs' && resolved.length > 1;
  if (inDocs && resolved.at(-1)?.endsWith(MARKDOWN_EXTENSION) === true) {
    return { kind: 'doc', sourcePath: resolved.slice(1).join('/'), anchor: fragment };
  }
  return { kind: 'repo', repoPath: resolved.join('/'), fragment };
}

function locate(source: string, from: number, url: string, offset: number): [number, number] | undefined {
  for (const candidate of [url, encodeURI(url)]) {
    const at = source.indexOf(candidate, from);
    if (at !== -1) return [offset + at, offset + at + candidate.length];
  }
  return undefined;
}

function normalizeSegments(segments: readonly string[]): string[] | undefined {
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') {
      out.push(segment);
      continue;
    }
    if (out.pop() === undefined) return undefined;
  }
  return out;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
