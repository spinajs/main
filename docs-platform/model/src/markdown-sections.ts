import GithubSlugger from 'github-slugger';
import type { Code } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { parseMarkdown, slugifyHeading } from './content-rules.ts';
import type { IndexCodeBlock, IndexSection } from './index-types.ts';
import { codeTitle, type DocStatus, readRootStatus } from './markdown-conventions.ts';

export interface ParsedSections {
  /** A depth 0 section (text before the first heading) has an empty heading; the caller names it after the page. */
  sections: IndexSection[];
  codeBlocks: IndexCodeBlock[];
  linkUrls: string[];
  /**
   * The source of every depth 1 heading, blank-line separated: `describeDocFile` picks the title from it
   * by its own rule without parsing the whole page a second time (each parse of the corpus costs ~12 s).
   */
  titleSource: string;
  pageStatus?: DocStatus;
}

interface HeadingStart {
  offset: number;
  slug: string;
  heading: string;
  depth: number;
}

export function normalizeNewlines(markdown: string): string {
  return markdown.replace(/\r\n?/g, '\n');
}

export function parseSections(markdown: string): ParsedSections {
  const slugger = new GithubSlugger();
  const starts: HeadingStart[] = [];
  const codeNodes: Code[] = [];
  const linkUrls: string[] = [];
  const titleHeadings: string[] = [];

  const root = parseMarkdown(markdown);
  // Same walk as headingSlugs: every heading in document order, nested ones too, so the
  // duplicate suffixes (-1, -2) match the anchors the site generates.
  visit(root, (node, _index, parent) => {
    if (node.type === 'heading') {
      const heading = toString(node);
      const slug = slugifyHeading(heading, slugger);
      const offset = node.position?.start.offset;
      if (parent?.type === 'root' && offset !== undefined) starts.push({ offset, slug, heading, depth: node.depth });
      if (node.depth === 1) titleHeadings.push(markdown.slice(offset, node.position?.end.offset));
    } else if (node.type === 'code') {
      codeNodes.push(node);
    } else if (node.type === 'link' || node.type === 'definition') {
      linkUrls.push(node.url);
    }
  });

  const pageStatus = readRootStatus(root)?.status;
  return {
    ...(pageStatus ? { pageStatus } : {}),
    sections: toSections(markdown, starts),
    codeBlocks: codeNodes.map((node) => toCodeBlock(node, starts)),
    linkUrls,
    titleSource: titleHeadings.join('\n\n'),
  };
}

function toSections(markdown: string, starts: readonly HeadingStart[]): IndexSection[] {
  const first = starts[0];
  if (first === undefined) return [{ slug: '', heading: '', depth: 0, markdown }];

  const sections: IndexSection[] = [];
  const hasPreamble = markdown.slice(0, first.offset).trim() !== '';
  if (hasPreamble) sections.push({ slug: '', heading: '', depth: 0, markdown: markdown.slice(0, first.offset) });

  const open: HeadingStart[] = [];
  starts.forEach((start, i) => {
    const from = i === 0 && !hasPreamble ? 0 : start.offset;
    const to = starts[i + 1]?.offset ?? markdown.length;
    while ((open.at(-1)?.depth ?? 0) >= start.depth) open.pop();
    const parent = open.at(-1);
    sections.push({
      slug: start.slug,
      heading: start.heading,
      depth: start.depth,
      markdown: markdown.slice(from, to),
      ...(parent ? { parentSlug: parent.slug } : {}),
    });
    open.push(start);
  });
  return sections;
}

function toCodeBlock(node: Code, starts: readonly HeadingStart[]): IndexCodeBlock {
  const offset = node.position?.start.offset ?? 0;
  let sectionSlug: string | undefined;
  for (const start of starts) {
    if (start.offset > offset) break;
    sectionSlug = start.slug;
  }
  const title = codeTitle(node.meta);
  return { lang: node.lang ?? '', code: node.value, ...(title !== undefined ? { title } : {}), ...(sectionSlug ? { sectionSlug } : {}) };
}
