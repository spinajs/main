import { expect, it } from 'vitest';
import { templateOf } from '../src/page-template.ts';

it.each([
  ['README.md', 'home'],
  ['http/README.md', 'package'],
  ['http/recipes/README.md', 'article'],
  ['http/10-responses.md', 'article'],
  ['examples/README.md', 'landing'],
  ['examples/03-rest-controller.md', 'article'],
  ['tooling.md', 'landing'],
  ['compiler/diagnostics/README.md', 'diagnostics'],
  ['compiler/diagnostics/DI001.md', 'diagnostic'],
  ['integrations/README.md', 'article'],
  ['getting-started.md', 'article'],
  ['whats-new-4.0.md', 'whats-new'],
  ['http/whats-new-4.0.md', 'article'],
])('templateOf(%s) is %s', (sourcePath, template) => {
  expect(templateOf(sourcePath, (folder) => folder === 'http')).toBe(template);
});
