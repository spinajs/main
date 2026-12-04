import type { StarlightRouteData } from '@astrojs/starlight/route-data';
import { describe, expect, it } from 'vitest';
import { pruneSidebar } from '../src/navigation/prune.ts';

type SidebarEntry = StarlightRouteData['sidebar'][number];

const link = (label: string, href: string, isCurrent = false): SidebarEntry => ({ type: 'link', label, href, isCurrent, badge: undefined, attrs: {} });
const group = (label: string, entries: SidebarEntry[]): SidebarEntry => ({ type: 'group', label, entries, collapsed: true, badge: undefined });

describe('pruneSidebar', () => {
  it('collapses other packages to one link and keeps the current package whole', () => {
    const sidebar = [
      link('Home', '/'),
      group('Core', [group('di', [link('Overview', '/di/'), link('Second', '/di/02-second/', true)]), group('cli', [link('Overview', '/cli/'), link('Build', '/cli/03-build/')])]),
    ];
    expect(pruneSidebar(sidebar)).toEqual([
      link('Home', '/'),
      group('Core', [group('di', [link('Overview', '/di/'), link('Second', '/di/02-second/', true)]), link('cli', '/cli/')]),
    ]);
  });

  it('leaves root page links inside groups untouched', () => {
    const sidebar = [group('Start here', [link('What is new', '/whats-new-4.0/')])];
    expect(pruneSidebar(sidebar)).toEqual(sidebar);
  });
});
