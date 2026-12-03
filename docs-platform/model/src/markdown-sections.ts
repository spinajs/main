import GithubSlugger from 'github-slugger';
import type { Code } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { parseMarkdown, slugifyHeading } from './content-rules.ts';
import type { IndexCodeBlock, IndexSection } from './index-types.ts';

export interface ParsedSections {
  sections: IndexSection[];
  codeBlocks: IndexCodeBlock[];
  linkUrls: string[];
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

export function parseSections(markdown: string, title: string): ParsedSections {
  const slugger = new GithubSlugger();
  const starts: HeadingStart[] = [];
  const codeNodes: Code[] = [];
  const linkUrls: string[] = [];

  // Same walk as headingSlugs: every heading in document order, nested ones too, so the
  // duplicate suffixes (-1, -2) match the anchors the site generates.
  visit(parseMarkdown(markdown), (node, _index, parent) => {
    if (node.type === 'heading') {
      const heading = toString(node);
      const slug = slugifyHeading(heading, slugger);
      const offset = node.position?.start.offset;
      if (parent?.type === 'root' && offset !== undefined) starts.push({ offset, slug, heading, depth: node.depth });
    } else if (node.type === 'code') {
      codeNodes.push(node);
    } else if (node.type === 'link' || node.type === 'definition') {
      linkUrls.push(node.url);
    }
  });

  return {
    sections: toSections(markdown, starts, title),
    codeBlocks: codeNodes.map((node) => toCodeBlock(node, starts)),
    linkUrls,
  };
}

function toSections(markdown: string, starts: readonly HeadingStart[], title: string): IndexSection[] {
  const first = starts[0];
  if (first === undefined) return [{ slug: '', heading: title, depth: 0, markdown }];

  const sections: IndexSection[] = [];
  const hasPreamble = markdown.slice(0, first.offset).trim() !== '';
  if (hasPreamble) sections.push({ slug: '', heading: title, depth: 0, markdown: markdown.slice(0, first.offset) });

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
  return { lang: node.lang ?? '', code: node.value, ...(sectionSlug ? { sectionSlug } : {}) };
}
