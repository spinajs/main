import type { PhrasingContent } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { parseMarkdown } from './content-rules.ts';
import type { TextPart } from './index-page.ts';
import type { ConventionProblem } from './markdown-conventions.ts';

/** The first paragraph of `docs/compiler/diagnostics/<CODE>.md`. */
export interface Diagnostic {
  title: TextPart[];
  severities: string[];
  /** What follows the severity, such as "an error from 5.0". */
  notes: string[];
  commands: string[];
  /** The sentences after the facts. */
  text: TextPart[];
}

const FACTS = /^\*\*(?<title>.+?)\.\*\* Severity: (?<severity>(?:error|warning|info)(?: \/ (?:error|warning|info))*)(?<notes>(?:, .+?)?)\. Reported by: (?<commands>`[^`]+`(?:, `[^`]+`)*)\.(?: (?<text>.+))?$/;

export function parseDiagnostic(markdown: string): Diagnostic | undefined {
  const first = parseMarkdown(markdown).children.find((node) => node.type === 'paragraph');
  const source = first?.children.map((node) => (node.type === 'strong' ? `**${node.children.map(sourceOf).join('')}**` : sourceOf(node))).join('');
  const facts = source === undefined ? undefined : FACTS.exec(source.replace(/\s+/g, ' '))?.groups;
  if (facts === undefined) return undefined;
  const { title = '', severity = '', notes = '', commands = '', text = '' } = facts;
  return {
    title: partsOf(title),
    severities: severity.split(' / '),
    notes: notes.split(', ').slice(1),
    commands: commands.replaceAll('`', '').split(', '),
    text: partsOf(text),
  };
}

/** The site makes chips of the facts. */
export function diagnosticProblems(markdown: string): ConventionProblem[] {
  if (parseDiagnostic(markdown) !== undefined) return [];
  const line = parseMarkdown(markdown).children.find((node) => node.type === 'paragraph')?.position?.start.line ?? 1;
  return [{ line, rule: 'diagnostic', message: 'start the page with: **<What is wrong>.** Severity: <error, warning or info>. Reported by: `<command>`.' }];
}

function sourceOf(node: PhrasingContent): string {
  return node.type === 'inlineCode' ? `\`${toString(node)}\`` : toString(node);
}

function partsOf(source: string): TextPart[] {
  return source.split('`').flatMap((text, index) => (text === '' ? [] : [{ text, code: index % 2 === 1 }]));
}
