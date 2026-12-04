import { collectLinks, headingSlugs, resolveDocLink, type DocLinkTarget, type DocRoute, type LinkOccurrence } from '@docs-platform/model/content-rules';

export interface LinkIndexEntry {
  route: DocRoute;
  slugs: ReadonlySet<string>;
}

export type LinkIndex = ReadonlyMap<string, LinkIndexEntry>;

export interface LinkTargets {
  pageBase: string;
  repoBlobBase: string;
  repoRawBase: string;
  repoPathExists: (repoPath: string) => boolean;
}

export interface LinkProblem {
  sourcePath: string;
  line: number;
  href: string;
  reason: string;
}

type Outcome = { href: string | undefined } | { reason: string };

interface Edit {
  range: [number, number];
  text: string;
}

export function buildLinkIndex(pages: readonly (DocRoute & { markdown: string })[]): LinkIndex {
  return new Map(pages.map((page) => [page.sourcePath, { route: page, slugs: new Set(headingSlugs(page.markdown)) }]));
}

export function rewriteLinks(page: { sourcePath: string; markdown: string }, index: LinkIndex, targets: LinkTargets): { markdown: string; problems: LinkProblem[] } {
  const edits: Edit[] = [];
  const problems: LinkProblem[] = [];
  for (const link of collectLinks(page.markdown)) {
    const outcome = hrefFor(page.sourcePath, link, resolveDocLink(page.sourcePath, link.url), index, targets);
    const reason = 'reason' in outcome ? outcome.reason : link.urlRange === undefined && outcome.href !== undefined ? 'cannot locate the link destination in the source' : undefined;
    if (reason !== undefined) {
      problems.push({ sourcePath: page.sourcePath, line: link.line, href: link.url, reason });
    } else if ('href' in outcome && outcome.href !== undefined && link.urlRange !== undefined) {
      edits.push({ range: link.urlRange, text: encodeURI(outcome.href) });
    }
  }
  return { markdown: applyEdits(page.markdown, edits), problems };
}

export function formatLinkProblems(problems: readonly LinkProblem[]): string {
  return [`${problems.length} broken link(s) in docs/:`, ...problems.map((p) => `  docs/${p.sourcePath}:${p.line}  ${p.href}  ${p.reason}`)].join('\n');
}

function hrefFor(fromPath: string, link: LinkOccurrence, target: DocLinkTarget, index: LinkIndex, targets: LinkTargets): Outcome {
  switch (target.kind) {
    case 'external':
      return { href: undefined };
    case 'invalid':
      return { reason: target.reason };
    case 'anchor': {
      const self = index.get(fromPath);
      if (self === undefined || !self.slugs.has(target.anchor)) return { reason: `no heading #${target.anchor} in this page` };
      return { href: targets.pageBase === '' ? undefined : `${targets.pageBase}${self.route.url}#${target.anchor}` };
    }
    case 'doc': {
      const entry = index.get(target.sourcePath);
      if (entry === undefined) return { reason: `docs/${target.sourcePath} is not a published page` };
      if (target.anchor !== undefined && !entry.slugs.has(target.anchor)) return { reason: `no heading #${target.anchor} in docs/${target.sourcePath}` };
      return { href: `${targets.pageBase}${entry.route.url}${target.anchor === undefined ? '' : `#${target.anchor}`}` };
    }
    case 'repo': {
      if (!targets.repoPathExists(target.repoPath)) return { reason: `${target.repoPath} is not tracked in the repository` };
      const base = link.kind === 'image' ? targets.repoRawBase : targets.repoBlobBase;
      return { href: `${base}${target.repoPath}${target.fragment === undefined ? '' : `#${target.fragment}`}` };
    }
  }
}

function applyEdits(source: string, edits: readonly Edit[]): string {
  let out = '';
  let cursor = 0;
  for (const edit of [...edits].sort((a, b) => a.range[0] - b.range[0])) {
    out += source.slice(cursor, edit.range[0]) + edit.text;
    cursor = edit.range[1];
  }
  return out + source.slice(cursor);
}
