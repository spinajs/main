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
      const title: Paragraph = {
        type: 'paragraph',
        data: { hName: 'p', hProperties: { className: ['starlight-aside__title'] } },
        children: [
          { type: 'emphasis', data: { hName: 'span', hProperties: { className: ['dp-callout-glyph'], ariaHidden: 'true' } }, children: [{ type: 'text', value: GLYPHS[alert.kind] }] },
          { type: 'text', value: alert.label },
        ],
      };
      const content: Blockquote = { type: 'blockquote', data: { hName: 'div', hProperties: { className: ['starlight-aside__content'] } }, children: alert.children };
      node.data = { hName: 'aside', hProperties: { className: ['starlight-aside', `starlight-aside--${alert.kind}`], ariaLabel: alert.label } };
      node.children = [title, content];
      // GitHub renders a marker inside an alert as text, so nested quotes are not read as alerts either.
      return SKIP;
    });
  };
}
