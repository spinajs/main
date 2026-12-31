import { describeDocFile } from '@docs-platform/model/content-rules';
import { parseIndexGroups } from '@docs-platform/model/index-groups';
import { expect, it } from 'vitest';
import { breadcrumbOf, searchPlace, underTab } from '../src/navigation/breadcrumb.ts';

const pages = [
  describeDocFile('README.md', '# Docs\n'),
  describeDocFile('getting-started.md', '# Getting started\n'),
  describeDocFile('http/README.md', '# `@spinajs/http`\n'),
  describeDocFile('http/recipes/README.md', '# Recipes\n'),
  describeDocFile('http/recipes/01-token.md', '# Token\n'),
  describeDocFile('audit-http/01-audit.md', '# Audit\n'),
  describeDocFile('recipes/README.md', '# Recipes\n'),
  describeDocFile('loose/01-page.md', '# Page\n'),
];
const pagesById = new Map(pages.map((page) => [page.id, page]));
const groups = parseIndexGroups('## Start here\n\n[a](getting-started.md)\n\n## Recipes\n\n[b](recipes/README.md)\n\n## HTTP\n\n[c](http/README.md) [d](audit-http/01-audit.md)\n');

it.each([
  ['index', []],
  ['getting-started', [{ label: 'Start here' }]],
  ['http', [{ label: 'HTTP' }]],
  ['http/recipes', [{ label: 'HTTP' }, { label: '@spinajs/http', url: '/http/' }]],
  ['http/recipes/01-token', [{ label: 'HTTP' }, { label: '@spinajs/http', url: '/http/' }, { label: 'Recipes', url: '/http/recipes/' }]],
  // No README, no link.
  ['audit-http/01-audit', [{ label: 'HTTP' }, { label: 'audit-http' }]],
  // The area has the same name as its only page.
  ['recipes', []],
  ['loose/01-page', [{ label: 'loose' }]],
])('gives %s the places above it', (id, expected) => {
  const page = pagesById.get(id);
  if (page === undefined) throw new Error(id);
  expect(breadcrumbOf(page, pagesById, groups)).toEqual(expected);
});

it('puts the tab first and names its landing page once', () => {
  const area = { label: 'Start here' };
  const examples = { label: 'Examples', url: '/examples/' };
  expect(underTab(examples, [area, examples])).toEqual([examples]);
  expect(underTab({ label: 'Docs', url: '/getting-started/' }, [area])).toEqual([{ label: 'Docs', url: '/getting-started/' }, area]);
  expect(underTab({ label: 'Packages' }, [area])).toEqual([{ label: 'Packages' }, area]);
  const codes = { label: 'Codes', url: '/compiler/diagnostics/' };
  expect(underTab({ label: 'Tooling' }, [area, { label: '@spinajs/compiler', url: '/compiler/' }, codes], '/compiler/')).toEqual([{ label: 'Tooling' }, codes]);
});

it('leaves the area out of the place in a search hit, except when nothing follows it', () => {
  const area = [{ label: 'Packages', url: '/packages/' }, { label: 'HTTP' }];
  expect(searchPlace(area)).toBe('Packages / HTTP');
  expect(searchPlace([...area, { label: '@spinajs/http', url: '/http/' }])).toBe('Packages / @spinajs/http');
});
