import type { Blockquote, Emphasis, Paragraph, PhrasingContent } from 'mdast';

type Properties = Readonly<Record<string, string | readonly string[]>>;

/** Markdown nodes that render as other elements, for the plugins that build blocks. */
export function paragraph(className: string, children: PhrasingContent[], hName = 'p'): Paragraph {
  return { type: 'paragraph', data: { hName, hProperties: { className: [className] } }, children };
}

export function span(className: readonly string[], children: PhrasingContent[], properties: Properties = {}): Emphasis {
  return { type: 'emphasis', data: { hName: 'span', hProperties: { className: [...className], ...properties } }, children };
}

export function box(className: readonly string[], children: Blockquote['children']): Blockquote {
  return { type: 'blockquote', data: { hName: 'div', hProperties: { className: [...className] } }, children };
}
