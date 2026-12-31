import type { Blockquote, Code, Paragraph, Parent, PhrasingContent, Root, Text } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { parseMarkdown } from './content-rules.ts';

export type CalloutKind = 'note' | 'tip' | 'caution' | 'danger';
export type DocStatus = 'experimental' | 'deprecated' | 'new';

export interface Alert {
  kind: CalloutKind;
  label: string;
  children: Blockquote['children'];
}

export interface StatusLine {
  status: DocStatus;
  since?: string;
  /** Length of the leading text a renderer replaces with a badge (`Status: Deprecated. ` for example). */
  prefixLength: number;
}

export interface FileTreeEntry {
  name: string;
  depth: number;
  folder: boolean;
  comment?: string;
}

export interface ConventionProblem {
  line: number;
  rule: 'callout' | 'status' | 'code-title' | 'tabs' | 'tree' | 'kind' | 'lead' | 'section-order' | 'feature-table' | 'card-text' | 'pages' | 'start-group' | 'whats-new' | 'diagnostic';
  message: string;
}

type AlertMarker = 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';

export const ALERT_MARKERS: Readonly<Record<AlertMarker, { kind: CalloutKind; label: string }>> = {
  NOTE: { kind: 'note', label: 'Note' },
  TIP: { kind: 'tip', label: 'Tip' },
  IMPORTANT: { kind: 'note', label: 'Important' },
  WARNING: { kind: 'caution', label: 'Warning' },
  CAUTION: { kind: 'danger', label: 'Caution' },
};

const ALERT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i;
const ANY_ALERT_MARKER = /^\[!([A-Za-z]+)\]/;
const TITLE_META = /(?:^|\s)title=(?:"([^"]*)"|'([^']*)')/;
// The status words end the line (a bare period allowed) or are followed by `. ` and a sentence.
const STATUS_LINE = /^Status: (Experimental|Deprecated|New in (\d+\.\d+))(?:\. |\.?(?:\r?\n|$))/;
const DRIVE_PREFIX = /^[A-Za-z]:/;
// `tree` and some editors write a no-break space after the box-drawing characters.
const TREE_GUIDE = /^(?:│[ \u00A0]{3}| {4})/;
const TREE_CONNECTOR = /^[├└]──[ \u00A0]/;
const TREE_COMMENT = /^(.*?)\s+#\s*(.*)$/;

export class FileTreeError extends Error {
  /** 1-based line in the fence body. */
  readonly line: number;

  constructor(line: number, message: string) {
    super(message);
    this.name = 'FileTreeError';
    this.line = line;
  }
}

export function readAlert(node: Blockquote): Alert | undefined {
  const [first, ...rest] = node.children;
  if (first?.type !== 'paragraph') return undefined;
  const [lead, ...inline] = first.children;
  if (lead?.type !== 'text') return undefined;
  const match = ALERT_MARKER.exec(lead.value);
  if (!match) return undefined;
  const { kind, label } = ALERT_MARKERS[markerName(match[1])];

  const remainder = lead.value.slice(match[0].length);
  // A hard break after the marker line (`[!NOTE]  `) belongs to the marker, not to the body.
  const body: PhrasingContent[] = remainder === '' && inline[0]?.type === 'break' ? inline.slice(1) : inline;
  if (remainder !== '') body.unshift({ type: 'text', value: remainder } satisfies Text);
  const children = body.length === 0 ? rest : [{ ...first, children: body } satisfies Paragraph, ...rest];
  return { kind, label, children };
}

function markerName(marker: string | undefined): AlertMarker {
  const name = marker?.toUpperCase();
  if (name === 'NOTE' || name === 'TIP' || name === 'IMPORTANT' || name === 'WARNING' || name === 'CAUTION') return name;
  throw new Error(`Not an alert marker: ${String(marker)}`);
}

export function codeTitle(meta: string | null | undefined): string | undefined {
  if (meta === null || meta === undefined) return undefined;
  const match = TITLE_META.exec(meta);
  if (!match) return undefined;
  return match[1] ?? match[2];
}

export function withoutTitle(meta: string | null | undefined): string | null {
  if (meta === null || meta === undefined) return null;
  const rest = meta.replace(TITLE_META, '').trim();
  return rest === '' ? null : rest;
}

export function isSafeTitle(title: string): boolean {
  if (title === '' || title.includes('\\') || title.startsWith('/') || DRIVE_PREFIX.test(title)) return false;
  return title.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

export function codeTabGroups(parent: Parent): Code[][] {
  const groups: Code[][] = [];
  let run: Code[] = [];
  for (const child of parent.children) {
    if (child.type === 'code' && codeTitle(child.meta) !== undefined) {
      run.push(child);
      continue;
    }
    if (run.length >= 2) groups.push(run);
    run = [];
  }
  if (run.length >= 2) groups.push(run);
  return groups;
}

export function readStatusLine(node: Paragraph): StatusLine | undefined {
  const lead = node.children[0];
  if (lead?.type !== 'text') return undefined;
  const match = STATUS_LINE.exec(lead.value);
  if (!match) return undefined;
  const prefixLength = match[0].length;
  const since = match[2];
  if (since !== undefined) return { status: 'new', since, prefixLength };
  return { status: match[1] === 'Experimental' ? 'experimental' : 'deprecated', prefixLength };
}

export function readPageStatus(markdown: string): Pick<StatusLine, 'status' | 'since'> | undefined {
  return readRootStatus(parseMarkdown(markdown));
}

/** The status line directly below the first depth 1 heading of the page. */
export function readRootStatus(root: Root): Pick<StatusLine, 'status' | 'since'> | undefined {
  const titleIndex = root.children.findIndex((node) => node.type === 'heading' && node.depth === 1);
  if (titleIndex === -1) return undefined;
  const next = root.children[titleIndex + 1];
  if (next?.type !== 'paragraph') return undefined;
  const line = readStatusLine(next);
  if (!line) return undefined;
  return line.since === undefined ? { status: line.status } : { status: line.status, since: line.since };
}

export function statusLabel(status: Pick<StatusLine, 'status' | 'since'>): string {
  switch (status.status) {
    case 'experimental':
      return 'Experimental';
    case 'deprecated':
      return 'Deprecated';
    case 'new':
      return status.since === undefined ? 'New' : `New in ${status.since}`;
  }
}

export function parseFileTree(text: string): FileTreeEntry[] {
  const entries: FileTreeEntry[] = [];
  let previousDepth = -1;
  text.split('\n').forEach((raw, index) => {
    if (/^ *\t/.test(raw)) throw new FileTreeError(index + 1, 'indent tree lines with spaces, not tabs');
    const { depth, rest } = treeDepth(raw.replace(/\r$/, ''));
    const commentMatch = TREE_COMMENT.exec(rest);
    const name = (commentMatch ? (commentMatch[1] ?? '') : rest).trim();
    if (name === '' || name === '│') return;
    if (depth > previousDepth + 1) {
      throw new FileTreeError(index + 1, `entry "${name}" is more than one level deeper than the line above`);
    }
    previousDepth = depth;
    const comment = commentMatch?.[2]?.trim();
    entries.push({ name, depth, folder: name.endsWith('/'), ...(comment ? { comment } : {}) });
  });
  return entries;
}

function treeDepth(line: string): { depth: number; rest: string } {
  let rest = line;
  let guides = 0;
  for (let guide = TREE_GUIDE.exec(rest); guide; guide = TREE_GUIDE.exec(rest)) {
    rest = rest.slice(guide[0].length);
    guides += 1;
  }
  const connector = TREE_CONNECTOR.exec(rest);
  if (connector) return { depth: guides + 1, rest: rest.slice(connector[0].length) };
  const spaces = /^ */.exec(line)?.[0].length ?? 0;
  return { depth: Math.floor(spaces / 2), rest: line.slice(spaces) };
}

/** Takes a parsed tree too, so a caller that also reads the page status parses the page once. */
export function validateConventions(markdown: string | Root): ConventionProblem[] {
  const problems: ConventionProblem[] = [];
  visit(typeof markdown === 'string' ? parseMarkdown(markdown) : markdown, (node, index, parent) => {
    const line = node.position?.start.line ?? 0;
    if ('children' in node) checkTabGroups(node, problems);
    if (node.type === 'blockquote') {
      checkAlert(node, line, problems);
    } else if (node.type === 'paragraph' && index !== undefined && parent?.children[index - 1]?.type === 'heading') {
      checkStatus(node, line, problems);
    } else if (node.type === 'code') {
      checkCode(node, line, problems);
    }
  });
  return problems.sort((a, b) => a.line - b.line);
}

function checkAlert(node: Blockquote, line: number, problems: ConventionProblem[]): void {
  if (readAlert(node)) return;
  const first = node.children[0];
  const lead = first?.type === 'paragraph' ? first.children[0] : undefined;
  if (lead?.type !== 'text') return;
  const marker = ANY_ALERT_MARKER.exec(lead.value)?.[1];
  if (marker === undefined || marker.toUpperCase() in ALERT_MARKERS) return;
  problems.push({ line, rule: 'callout', message: `unknown alert marker [!${marker}]; use NOTE, TIP, IMPORTANT, WARNING or CAUTION` });
}

function checkStatus(node: Paragraph, line: number, problems: ConventionProblem[]): void {
  const text = toString(node);
  if (!text.startsWith('Status:') || readStatusLine(node)) return;
  if (node.children[0]?.type !== 'text') {
    problems.push({ line, rule: 'status', message: 'write "Status:" as plain text, without emphasis or code' });
    return;
  }
  const written = text.split(/\r?\n/, 1)[0] ?? text;
  problems.push({
    line,
    rule: 'status',
    message: `unknown status "${written}"; use Experimental, Deprecated or New in <major>.<minor>, alone on the line or followed by ". "`,
  });
}

function checkCode(node: Code, line: number, problems: ConventionProblem[]): void {
  const title = codeTitle(node.meta);
  if (title !== undefined && !isSafeTitle(title)) {
    problems.push({ line, rule: 'code-title', message: `title "${title}" must be a relative path inside the project` });
  }
  if (node.lang !== 'tree') return;
  try {
    parseFileTree(node.value);
  } catch (error) {
    if (!(error instanceof FileTreeError)) throw error;
    problems.push({ line: line + error.line, rule: 'tree', message: error.message });
  }
}

function checkTabGroups(parent: Parent, problems: ConventionProblem[]): void {
  for (const group of codeTabGroups(parent)) {
    const seen = new Set<string>();
    for (const code of group) {
      const title = codeTitle(code.meta) ?? '';
      if (seen.has(title)) {
        problems.push({ line: code.position?.start.line ?? 0, rule: 'tabs', message: `tab title "${title}" repeats in one group` });
      }
      seen.add(title);
    }
  }
}
