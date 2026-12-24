import { expect, it } from 'vitest';
import { templateOf } from '../src/page-template.ts';

it.each([
  ['README.md', 'home'],
  ['http/README.md', 'package'],
  ['http/recipes/README.md', 'article'],
  ['http/10-responses.md', 'article'],
  ['examples/README.md', 'article'],
  ['getting-started.md', 'article'],
])('templateOf(%s) is %s', (sourcePath, template) => {
  expect(templateOf(sourcePath, (folder) => folder === 'http')).toBe(template);
});
