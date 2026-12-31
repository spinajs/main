import { diagnosticProblems } from '@docs-platform/model/diagnostic-page';
import { validateIndex } from '@docs-platform/model/index-groups';
import { validateStartGroups } from '@docs-platform/model/index-page';
import { validateConventions, type ConventionProblem } from '@docs-platform/model/markdown-conventions';
import { packageReadmeProblems } from '@docs-platform/model/package-readme';
import { templateOf, type PageTemplate } from '@docs-platform/model/page-template';
import { whatsNewProblems } from '@docs-platform/model/whats-new-page';
import type { Root } from 'mdast';
import { buildLinkIndex, rewriteLinks, type LinkTargets } from './links.ts';
import { listTrackedPaths } from './repo-paths.ts';
import { loadDocsTree } from './tree.ts';

interface Finding {
  sourcePath: string;
  line: number;
  text: string;
}

/** The problems that fail the site build, without building it: broken links and broken Markdown conventions. */
export async function checkDocs(repoRoot: string): Promise<string[]> {
  const [pages, tracked] = await Promise.all([loadDocsTree(repoRoot), listTrackedPaths(repoRoot)]);
  // Only the problems matter, so the link targets need no site settings.
  const targets: LinkTargets = {
    pageBase: '',
    repoBlobBase: 'https://example.invalid/blob/HEAD/',
    repoRawBase: 'https://example.invalid/raw/HEAD/',
    repoPathExists: (path) => tracked.has(path),
  };
  const isPackage = (folder: string): boolean => tracked.has(`packages/${folder}/package.json`);
  const index = buildLinkIndex(pages);
  const findings: Finding[] = [];
  for (const page of pages) {
    for (const problem of rewriteLinks(page, index, targets).problems) {
      findings.push({ sourcePath: page.sourcePath, line: problem.line, text: `docs/${page.sourcePath}:${problem.line} link ${problem.href}: ${problem.reason}` });
    }
    for (const problem of pageConventionProblems(page.markdown, templateOf(page.sourcePath, isPackage))) {
      findings.push({ sourcePath: page.sourcePath, line: problem.line, text: formatConventionProblem(page.sourcePath, problem) });
    }
  }
  for (const problem of packageReadmeProblems(pages, isPackage)) {
    findings.push({ sourcePath: problem.sourcePath, line: problem.line, text: formatConventionProblem(problem.sourcePath, problem) });
  }
  findings.sort((a, b) => (a.sourcePath === b.sourcePath ? a.line - b.line : a.sourcePath < b.sourcePath ? -1 : 1));
  return findings.map((finding) => finding.text);
}

/** What the Markdown of a page needs for its template. The rules of `package` look at the whole folder: packageReadmeProblems. */
const TEMPLATE_RULES: Record<PageTemplate, ((markdown: string) => ConventionProblem[]) | undefined> = {
  article: undefined,
  diagnostic: diagnosticProblems,
  diagnostics: undefined,
  home: (markdown) => [...validateIndex(markdown), ...validateStartGroups(markdown)],
  landing: undefined,
  package: undefined,
  'whats-new': whatsNewProblems,
};

export function pageConventionProblems(markdown: string, template: PageTemplate, tree?: Root): ConventionProblem[] {
  return [...validateConventions(tree ?? markdown), ...(TEMPLATE_RULES[template]?.(markdown) ?? [])].sort((a, b) => a.line - b.line);
}

export function formatConventionProblem(sourcePath: string, problem: ConventionProblem): string {
  return `docs/${sourcePath}:${problem.line} ${problem.rule}: ${problem.message}`;
}
