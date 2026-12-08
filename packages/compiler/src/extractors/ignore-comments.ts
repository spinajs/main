import { ts } from '@spinajs/compiler-api';
import type { SourceRef } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';

/** One `// spinajs-<area>-ignore <CODE>: <reason>` comment, at its 1-based place in the file. */
export interface IgnoreComment {
  code: string;
  reason: string;
  line: number;
  col: number;
}

/** An ignore comment as a manifest section lists it. */
export interface IgnoreEntry {
  code: string;
  reason: string;
  source: SourceRef;
}

/**
 * The `//` comments of a file, read as comment ranges so that a marker inside a string or template is none.
 * Every comment follows some token, punctuation included (`{ // …`, `, // …`), so the ranges are read after each
 * token's end: the trailing ones on its line and the leading ones on the lines below. JSDoc nodes sit inside a
 * comment and are not walked. The comment scanner reads JSX text as code, so a range inside it is dropped.
 */
function lineComments(file: ts.SourceFile): ts.CommentRange[] {
  const out = new Map<number, ts.CommentRange>();
  const jsxText: ts.Node[] = [];
  const add = (ranges: ts.CommentRange[] | undefined): void => {
    for (const r of ranges ?? []) if (r.kind === ts.SyntaxKind.SingleLineCommentTrivia) out.set(r.pos, r);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) return;
    if (ts.isJsxText(node)) jsxText.push(node);
    const children = node.getChildren(file);
    children.forEach(visit);
    if (children.length > 0) return;
    add(ts.getTrailingCommentRanges(file.text, node.getEnd()));
    add(ts.getLeadingCommentRanges(file.text, node.getEnd()));
  };
  add(ts.getLeadingCommentRanges(file.text, 0));
  visit(file);
  return [...out.values()].filter((r) => !jsxText.some((t) => r.pos >= t.pos && r.pos < t.end)).sort((a, b) => a.pos - b.pos);
}

/**
 * The ignore comments of `file`. `pattern` is matched against one whole `//` comment: anchor it at `^//`, capture the
 * code, then the reason, and do not make it global (`exec` would resume from the last match).
 */
export function ignoreCommentsOf(file: ts.SourceFile, pattern: RegExp, ranges: readonly ts.CommentRange[] = lineComments(file)): IgnoreComment[] {
  return ranges.flatMap((range) => {
    const match = pattern.exec(file.text.slice(range.pos, range.end));
    if (match === null) return [];
    const { line, character } = file.getLineAndCharacterOfPosition(range.pos);
    return [{ code: match[1], reason: match[2], line: line + 1, col: character + 1 }];
  });
}

function lineCommentsOnce(file: ts.SourceFile, ctx: ExtractorContext): readonly ts.CommentRange[] {
  const known = ctx.lineComments.get(file);
  if (known) return known;
  const ranges = lineComments(file);
  ctx.lineComments.set(file, ranges);
  return ranges;
}

/** The ignore comments of every file, as a section's `ignores`. */
export function ignoreCommentsIn(files: readonly ts.SourceFile[], ctx: ExtractorContext, pattern: RegExp): IgnoreEntry[] {
  return files.flatMap((file) => ignoreCommentsOf(file, pattern, lineCommentsOnce(file, ctx)).map(({ code, reason, line, col }) => ({ code, reason, source: { ...ctx.sourceRef(file), line, col } })));
}
