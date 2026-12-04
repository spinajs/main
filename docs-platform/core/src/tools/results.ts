import type { CallToolResult } from '@modelcontextprotocol/server';

import type { SectionInfo } from '../store/types.ts';
import type { OutputWindow } from './output-window.ts';

export const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;

export function textResult(text: string, structuredContent?: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text }], ...(structuredContent ? { structuredContent } : {}) };
}

export function errorResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

export function truncationNotice(
  tool: string,
  args: Record<string, string>,
  window: OutputWindow,
  outline: readonly SectionInfo[],
): string {
  const next = JSON.stringify({ ...args, offset: window.nextOffset });
  const sections = outline
    .filter((section) => section.depth >= 2 && section.depth <= 3)
    .slice(0, 60)
    .map((section) => `${'  '.repeat(section.depth - 2)}- ${section.slug}`)
    .join('\n');
  return (
    `[Truncated: characters ${String(window.start)}-${String(window.end)} of ${String(window.total)}. ` +
    `Continue with ${tool} ${next}, or read one section with get_section. Sections:\n${sections}]`
  );
}
