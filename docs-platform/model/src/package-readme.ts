import type { Root, Table } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { type DocLinkTarget, parseMarkdown, resolveDocLink, routeOf } from './content-rules.ts';
import { cellText } from './index-groups.ts';
import type { SourceFile } from './index-types.ts';
import { type ConventionProblem, readStatusLine } from './markdown-conventions.ts';
import { templateOf } from './page-template.ts';
import { READMES_NOT_IN_NEW_SHAPE } from './readmes-not-in-new-shape.ts';

export interface FeatureRow {
  /** Undefined for a row without a link. */
  target: DocLinkTarget | undefined;
  name: string;
  text: string;
  line: number;
}

export interface FeatureGroup {
  /** Undefined for the table before the first `###` heading. */
  label: string | undefined;
  rows: FeatureRow[];
}

export interface ReadmeProblem extends ConventionProblem {
  sourcePath: string;
}

const FEATURES = 'Features';
const FEATURE_COLUMNS = 'Feature | What it does';
const MAX_CARD_TEXT = 90;
const MAX_LEAD = 400;
const FIRST_SECTIONS = ['Install', FEATURES, 'Quick start', 'Not in this package'];
const RECIPES = 'Recipes';
const LAST_SECTION = 'Related packages';

/** The feature tables of `docs/<package>/README.md`, in reading order. */
export function parseFeatureGroups(readme: SourceFile): FeatureGroup[] {
  return featureTables(parseMarkdown(readme.markdown)).map(({ label, table }) => ({ label, rows: featureRows(readme.sourcePath, table) }));
}

/** The tables the site shows as cards. A table with other columns stays a table. */
export function featureCardTables(root: Root): Table[] {
  return featureTables(root).flatMap(({ table }) => (columnsOf(table) === FEATURE_COLUMNS ? [table] : []));
}

/** Checks every package README that is not listed in `unshaped`; `pages` is the whole docs tree. */
export function packageReadmeProblems(
  pages: readonly SourceFile[],
  isPackage: (folder: string) => boolean,
  unshaped: readonly string[] = READMES_NOT_IN_NEW_SHAPE,
): ReadmeProblem[] {
  return pages.flatMap((page) => {
    const folder = routeOf(page.sourcePath).package;
    if (templateOf(page.sourcePath, isPackage) !== 'package' || unshaped.includes(folder)) return [];
    const folderPages = pages.map(({ sourcePath }) => sourcePath).filter((path) => path !== page.sourcePath && path.startsWith(`${folder}/`));
    return validatePackageReadme(page, folderPages).map((problem) => ({ ...problem, sourcePath: page.sourcePath }));
  });
}

/** A missing section is not an error, so a README without `## Features` may leave pages unlinked. */
export function validatePackageReadme(readme: SourceFile, folderPages: readonly string[]): ConventionProblem[] {
  const root = parseMarkdown(readme.markdown);
  return [...checkLead(root), ...checkSectionOrder(root), ...checkFeatures(root, readme.sourcePath, folderPages)].sort((a, b) => a.line - b.line);
}

function featureTables(root: Root): { label: string | undefined; table: Table }[] {
  const tables: { label: string | undefined; table: Table }[] = [];
  let inFeatures = false;
  let label: string | undefined;
  for (const node of root.children) {
    if (node.type === 'heading' && node.depth <= 2) {
      inFeatures = node.depth === 2 && toString(node).trim() === FEATURES;
    } else if (inFeatures && node.type === 'heading' && node.depth === 3) {
      label = toString(node).trim();
    } else if (inFeatures && node.type === 'table') {
      tables.push({ label, table: node });
    }
  }
  return tables;
}

function columnsOf(table: Table): string {
  return (table.children[0]?.children ?? []).map((cell) => toString(cell).trim()).join(' | ');
}

function featureRows(sourcePath: string, table: Table): FeatureRow[] {
  return table.children.slice(1).map((row) => {
    let target: DocLinkTarget | undefined;
    const [first] = row.children;
    if (first !== undefined) {
      visit(first, 'link', (link) => {
        target ??= resolveDocLink(sourcePath, link.url);
      });
    }
    return { target, name: cellText(row, 0), text: cellText(row, 1), line: row.position?.start.line ?? 0 };
  });
}

function checkLead(root: Root): ConventionProblem[] {
  const title = root.children.findIndex((node) => node.type === 'heading' && node.depth === 1);
  const lead = root.children.slice(title + 1).find((node) => node.type === 'heading' || (node.type === 'paragraph' && readStatusLine(node) === undefined));
  if (lead?.type !== 'paragraph') return [];
  const { length } = toString(lead);
  return length <= MAX_LEAD ? [] : [{ line: lead.position?.start.line ?? 0, rule: 'lead', message: `the first paragraph has ${String(length)} characters; use at most ${String(MAX_LEAD)}` }];
}

function checkSectionOrder(root: Root): ConventionProblem[] {
  const problems: ConventionProblem[] = [];
  let latest = { name: '', rank: 0 };
  for (const node of root.children) {
    if (node.type !== 'heading' || node.depth !== 2) continue;
    const name = toString(node).trim();
    const rank = sectionRank(name);
    if (name === 'Related') problems.push({ line: node.position?.start.line ?? 0, rule: 'section-order', message: `rename "Related" to "${LAST_SECTION}"` });
    if (rank >= latest.rank) {
      latest = { name, rank };
    } else {
      const hint = latest.name === RECIPES ? `; remove "${RECIPES}" when "${FEATURES}" has a row for it` : '';
      problems.push({ line: node.position?.start.line ?? 0, rule: 'section-order', message: `"${name}" must come before "${latest.name}"${hint}` });
    }
  }
  return problems;
}

function sectionRank(name: string): number {
  if (name === LAST_SECTION) return FIRST_SECTIONS.length + 1;
  const index = FIRST_SECTIONS.indexOf(name);
  return index === -1 ? FIRST_SECTIONS.length : index;
}

function checkFeatures(root: Root, sourcePath: string, folderPages: readonly string[]): ConventionProblem[] {
  const heading = root.children.find((node) => node.type === 'heading' && node.depth === 2 && toString(node).trim() === FEATURES);
  if (heading === undefined) return [];
  const headingLine = heading.position?.start.line ?? 0;
  const tables = featureTables(root);
  if (tables.length === 0) return [{ line: headingLine, rule: 'feature-table', message: `"${FEATURES}" has no table with the columns ${FEATURE_COLUMNS}` }];

  const problems: ConventionProblem[] = [];
  const linked = new Set<string>();
  tables.forEach(({ label, table }, index) => {
    const line = table.position?.start.line ?? 0;
    const columns = columnsOf(table);
    if (columns !== FEATURE_COLUMNS) problems.push({ line, rule: 'feature-table', message: `the columns are ${columns}; use ${FEATURE_COLUMNS}, or move the table out of "${FEATURES}"` });
    if (index > 0 && tables[index - 1]?.label === label) {
      problems.push({ line, rule: 'feature-table', message: 'second table in one group; put a ### heading above it' });
    }
    for (const row of featureRows(sourcePath, table)) {
      if (row.text.length > MAX_CARD_TEXT) {
        problems.push({ line: row.line, rule: 'card-text', message: `the text of "${row.name}" has ${String(row.text.length)} characters; use at most ${String(MAX_CARD_TEXT)}` });
      }
      if (row.target?.kind !== 'doc' || !folderPages.includes(row.target.sourcePath)) continue;
      if (linked.has(row.target.sourcePath)) problems.push({ line: row.line, rule: 'pages', message: `docs/${row.target.sourcePath} is linked by an earlier row` });
      linked.add(row.target.sourcePath);
    }
  });
  for (const page of folderPages) {
    if (needsRow(page) && !linked.has(page)) problems.push({ line: headingLine, rule: 'pages', message: `no row links docs/${page}` });
  }
  return problems;
}

/** Pages of a subfolder (`recipes/`, `diagnostics/`) are listed by the README of that folder, which gets the row. */
function needsRow(page: string): boolean {
  const [, ...path] = page.split('/');
  return path.length === 1 || (path.length === 2 && path[1] === 'README.md');
}
