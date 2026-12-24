import { INDEX_SOURCE, validateIndex } from '@docs-platform/model/index-groups';
import { validateConventions, type ConventionProblem } from '@docs-platform/model/markdown-conventions';
import { packageReadmeProblems } from '@docs-platform/model/package-readme';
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
  const index = buildLinkIndex(pages);
  const findings: Finding[] = [];
  for (const page of pages) {
    for (const problem of rewriteLinks(page, index, targets).problems) {
      findings.push({ sourcePath: page.sourcePath, line: problem.line, text: `docs/${page.sourcePath}:${problem.line} link ${problem.href}: ${problem.reason}` });
    }
    for (const problem of pageConventionProblems(page)) {
      findings.push({ sourcePath: page.sourcePath, line: problem.line, text: formatConventionProblem(page.sourcePath, problem) });
    }
  }
  for (const problem of packageReadmeProblems(pages, (folder) => tracked.has(`packages/${folder}/package.json`))) {
    findings.push({ sourcePath: problem.sourcePath, line: problem.line, text: formatConventionProblem(problem.sourcePath, problem) });
  }
  findings.sort((a, b) => (a.sourcePath === b.sourcePath ? a.line - b.line : a.sourcePath < b.sourcePath ? -1 : 1));
  return findings.map((finding) => finding.text);
}

/** The docs index (`docs/README.md`) also gets the Kind check on its package tables. */
export function pageConventionProblems(page: { sourcePath: string; markdown: string }, tree?: Root): ConventionProblem[] {
  const problems = validateConventions(tree ?? page.markdown);
  return page.sourcePath === INDEX_SOURCE ? [...problems, ...validateIndex(page.markdown)].sort((a, b) => a.line - b.line) : problems;
}

export function formatConventionProblem(sourcePath: string, problem: ConventionProblem): string {
  return `docs/${sourcePath}:${problem.line} ${problem.rule}: ${problem.message}`;
}
