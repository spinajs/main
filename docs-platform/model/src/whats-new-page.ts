import type { Code, Paragraph, RootContent } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { parseMarkdown } from './content-rules.ts';
import type { ConventionProblem } from './markdown-conventions.ts';

const TOUR = 'The tour';

/** What `docs/whats-new-X.Y.md` needs for its template, which puts the text of a topic left of its one sample. */
export function whatsNewProblems(markdown: string): ConventionProblem[] {
  const problems: ConventionProblem[] = [];
  const add = (line: number, message: string): void => void problems.push({ line, rule: 'whats-new', message });
  const { children } = parseMarkdown(markdown);
  const starts = children.flatMap((node, index) => (node.type === 'heading' && node.depth <= 3 ? [{ node, index }] : []));
  let inTour = false;
  let topics = 0;
  starts.forEach(({ node: heading, index }, at) => {
    const name = toString(heading).trim();
    const body = children.slice(index + 1, starts[at + 1]?.index);
    if (heading.depth < 3) inTour = heading.depth === 2 && name === TOUR;
    if (inTour && heading.depth === 3) {
      topics += 1;
      const second = body.filter((node): node is Code => node.type === 'code')[1];
      if (second) add(lineOf(second), `"${name}" has two code blocks; keep one sample per topic and leave the other to the linked page`);
      if (!isReadMore(body.at(-1))) add(lineOf(heading), `end "${name}" with a line of its own: Read more: [<page title>](<path>)`);
    } else if (!inTour && heading.depth === 2) {
      for (const item of body.flatMap((node) => (node.type === 'list' ? node.children : []))) {
        const [first] = item.children;
        if (first?.type !== 'paragraph' || first.children[0]?.type !== 'strong') add(lineOf(item), 'start the bullet with a short bold sentence, then explain: - **It does not do X.** <what happens instead>');
      }
    }
  });
  if (topics === 0) add(1, `add "## ${TOUR}" with one "### <topic>" for each thing a reader can do now`);
  return problems;
}

function lineOf(node: RootContent): number {
  return node.position?.start.line ?? 0;
}

function isReadMore(node: RootContent | undefined): node is Paragraph {
  if (node?.type !== 'paragraph') return false;
  const [label, link, ...rest] = node.children;
  return label?.type === 'text' && label.value === 'Read more: ' && link?.type === 'link' && rest.length === 0;
}
