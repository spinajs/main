import GithubSlugger from 'github-slugger';
import type { Root } from 'mdast';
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
  const id = idSegments.length === 0 ? 'index' : idSegments.join('/');
  return {
    sourcePath,
    id,
    url: idSegments.length === 0 ? '/' : `/${id}/`,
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
