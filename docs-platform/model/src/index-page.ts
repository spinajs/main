import type { List, Paragraph, PhrasingContent, Table, TableCell } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { parseMarkdown, resolveDocLink, routeOf } from './content-rules.ts';
import { INDEX_SOURCE } from './index-groups.ts';
import type { ConventionProblem } from './markdown-conventions.ts';

/** Plain text or inline code. Other inline marks and links come out as plain text. */
export interface TextPart {
  text: string;
  code: boolean;
}

export interface PageLink {
  title: string;
  /** Address on the site. */
  href: string;
}

/** An H3 under `## Start here`, its paragraph and its list of links. */
export interface StartGroup {
  title: string;
  text: TextPart[];
  links: PageLink[];
  line: number;
}

/** A row of a table whose first header is `Page`. */
export interface PageRow extends PageLink {
  /** The H2 above the table. */
  section: string;
  text: TextPart[];
}

/** What `docs/README.md` holds besides the package areas, which parseIndexGroups reads. */
export interface IndexPage {
  headline?: string;
  /** The headline of `## Start here`. */
  startHeadline?: string;
  lead: TextPart[];
  groups: StartGroup[];
  pages: PageRow[];
}

export const START_SECTION = 'Start here';

export function parseIndexPage(readme: string): IndexPage {
  const index: IndexPage = { lead: [], groups: [], pages: [] };
  let section: string | undefined;
  let group: StartGroup | undefined;
  for (const node of parseMarkdown(readme).children) {
    if (node.type === 'heading') {
      group = undefined;
      if (node.depth === 2) section = toString(node).trim();
      if (node.depth === 3 && section === START_SECTION) {
        group = { title: toString(node).trim(), text: [], links: [], line: node.position?.start.line ?? 0 };
        index.groups.push(group);
      }
    } else if (node.type === 'paragraph') {
      const headline = group === undefined ? headlineOf(node) : undefined;
      if (headline !== undefined && section === undefined) index.headline = headline;
      else if (headline !== undefined && section === START_SECTION) index.startHeadline = headline;
      else if (group !== undefined) group.text = textParts(node);
      else if (section === undefined && index.lead.length === 0) index.lead = textParts(node);
    } else if (node.type === 'list') {
      group?.links.push(...pageLinks(node));
    } else if (node.type === 'table' && section !== undefined) {
      index.pages.push(...pageRows(node, section));
    }
  }
  return index;
}

/** The text of a paragraph that is bold and nothing else. Below a heading the site shows it as a headline. */
export function headlineOf({ children }: Paragraph): string | undefined {
  const [strong, ...rest] = children;
  return strong?.type === 'strong' && rest.length === 0 ? toString(strong) : undefined;
}

/** The site shows each group as a card, which needs a text and a place to go. */
export function validateStartGroups(readme: string): ConventionProblem[] {
  return parseIndexPage(readme)
    .groups.filter(({ text, links }) => text.length === 0 || links.length === 0)
    .map(({ title, line }) => ({ line, rule: 'start-group', message: `"${title}" needs a paragraph and a list of links to pages in docs/` }));
}

export function textParts({ children }: { children: PhrasingContent[] }): TextPart[] {
  return children.map((node) => ({ text: toString(node), code: node.type === 'inlineCode' }));
}

function pageLinks(node: List | TableCell): PageLink[] {
  const links: PageLink[] = [];
  visit(node, 'link', (link) => {
    const target = resolveDocLink(INDEX_SOURCE, link.url);
    if (target.kind !== 'doc') return;
    const anchor = target.anchor === undefined ? '' : `#${target.anchor}`;
    links.push({ title: toString(link), href: routeOf(target.sourcePath).url + anchor });
  });
  return links;
}

function pageRows(table: Table, section: string): PageRow[] {
  const [header, ...rows] = table.children;
  const first = header?.children[0];
  if (first === undefined || toString(first).trim() !== 'Page') return [];
  return rows.flatMap(({ children: [page, text] }) => {
    const link = page && pageLinks(page)[0];
    return link === undefined ? [] : [{ ...link, section, text: text === undefined ? [] : textParts(text) }];
  });
}
