import { readAlert, type CalloutKind } from '@docs-platform/model/markdown-conventions';
import type { Blockquote, Paragraph, Root } from 'mdast';
import { SKIP, visit } from 'unist-util-visit';

const GLYPHS: Readonly<Record<CalloutKind, string>> = { note: 'i', tip: '+', caution: '!', danger: '×' };

/** Renders GitHub alerts with Starlight's aside markup, so Starlight's aside styles apply without `:::` directives. */
export function remarkAlerts() {
  return (tree: Root): void => {
    visit(tree, 'blockquote', (node) => {
      const alert = readAlert(node);
      if (!alert) return;
      Object.assign(node, callout(alert.kind, alert.label, alert.children));
      // GitHub renders a marker inside an alert as text, so nested quotes are not read as alerts either.
      return SKIP;
    });
  };
}

export function callout(kind: CalloutKind, label: string, children: Blockquote['children'], id?: string): Blockquote {
  const title: Paragraph = {
    type: 'paragraph',
    data: { hName: 'p', hProperties: { className: ['starlight-aside__title'] } },
    children: [
      { type: 'emphasis', data: { hName: 'span', hProperties: { className: ['dp-callout-glyph'], ariaHidden: 'true' } }, children: [{ type: 'text', value: GLYPHS[kind] }] },
      { type: 'text', value: label },
    ],
  };
  const content: Blockquote = { type: 'blockquote', data: { hName: 'div', hProperties: { className: ['starlight-aside__content'] } }, children };
  return {
    type: 'blockquote',
    data: { hName: 'aside', hProperties: { id, className: ['starlight-aside', `starlight-aside--${kind}`], ariaLabel: label } },
    children: [title, content],
  };
}
