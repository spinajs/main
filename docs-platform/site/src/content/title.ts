import { parseMarkdown } from '@docs-platform/model/content-rules';

const LEADING_BLANK_LINES = /^(?:[ \t]*\r?\n)+/;

/** starlight-llms-txt writes `# <title>` itself, so the body it reads must not repeat it. */
export function removeTitle(markdown: string): string {
  const first = parseMarkdown(markdown).children[0];
  const end = first?.position?.end.offset;
  if (first?.type !== 'heading' || first.depth !== 1 || end === undefined) return markdown;
  return markdown.slice(end).replace(LEADING_BLANK_LINES, '');
}
