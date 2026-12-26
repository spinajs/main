import { expect, it } from 'vitest';
import { whatsNewProblems } from '../src/whats-new-page.ts';

const CODE = '```sh\nspinajs build\n```';
const MORE = 'Read more: [Doctor](compiler/doctor.md)';
const page = (...topic: string[]): string => ['# What is new in 4.1', 'Lead.', '## The tour', '### Doctor', ...topic].join('\n\n');

it('accepts topics with and without a sample, and limits that start with a bold sentence', () => {
  expect(whatsNewProblems(page('Text.', CODE, MORE, '### Build', 'Text.', '- a plain bullet', MORE, '## Known limits in 4.1', '- **No menu.** Later.'))).toEqual([]);
});

it.each([
  ['a page without a tour', '# What is new in 4.1\n\n## Doctor\n\nText.', 1, 'add "## The tour"'],
  ['a tour without topics', '# What is new in 4.1\n\n## The tour\n\nText.', 1, 'add "## The tour"'],
  ['a topic without a link', page('Text.', CODE), 7, 'end "Doctor" with a line of its own: Read more:'],
  ['text after the link', page('Text.', `${MORE}.`), 7, 'end "Doctor"'],
  ['a second sample', page('Text.', CODE, CODE, MORE), 15, '"Doctor" has two code blocks'],
  ['a limit without a bold sentence', page(MORE, '## Known limits', '- No menu.'), 13, 'start the bullet with a short bold sentence'],
])('reports %s', (_name, markdown, line, message) => {
  const problems = whatsNewProblems(markdown);
  expect(problems.map((problem) => [problem.rule, problem.line])).toEqual([['whats-new', line]]);
  expect(problems[0]?.message).toContain(message);
});
