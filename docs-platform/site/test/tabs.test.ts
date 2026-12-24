import { routeOf } from '@docs-platform/model/content-rules';
import { describe, expect, it } from 'vitest';
import { tabOf, visibleTabs } from '../src/navigation/tabs.ts';

const GUIDES = new Set(['manifest/deploying.md']);

describe('tabOf', () => {
  it.each([
    ['README.md', 'docs'],
    ['getting-started.md', 'docs'],
    ['migrating/README.md', 'docs'],
    ['integrations/prisma.md', 'docs'],
    ['manifest/deploying.md', 'docs'],
    ['manifest/README.md', 'packages'],
    ['http/README.md', 'packages'],
    ['http/recipes/README.md', 'packages'],
    ['http-socket-example/README.md', 'packages'],
    ['examples/README.md', 'examples'],
    ['recipes/11-ship-to-production.md', 'examples'],
    ['tooling.md', 'tooling'],
    ['compiler/doctor.md', 'tooling'],
    ['compiler/diagnostics/AUTHZ001.md', 'tooling'],
    ['compiler/09-doctor-api.md', 'packages'],
    ['whats-new-4.0.md', 'whats-new'],
  ])('puts %s under %s', (sourcePath, tab) => {
    expect(tabOf(routeOf(sourcePath), GUIDES)).toBe(tab);
  });
});

describe('visibleTabs', () => {
  it('leaves out a tab without a landing page', () => {
    expect(visibleTabs(new Set(['index', 'getting-started', 'packages', 'examples/01-a', 'tooling']), undefined).map((tab) => tab.url)).toEqual(['/getting-started/', '/packages/', '/tooling/']);
  });

  it("opens the given What's new page, not the newest one", () => {
    expect(visibleTabs(new Set(['whats-new-4.0', 'whats-new-4.1']), 'whats-new-4.0.md')).toEqual([{ id: 'whats-new', label: "What's new", url: '/whats-new-4.0/' }]);
  });
});
