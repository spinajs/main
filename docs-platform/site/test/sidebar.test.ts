import { describeDocFile } from '@docs-platform/model/content-rules';
import type { IndexGroup } from '@docs-platform/model/index-groups';
import { describe, expect, it } from 'vitest';
import { buildSidebar } from '../src/navigation/sidebar.ts';

const page = (sourcePath: string, title: string) => describeDocFile(sourcePath, `# ${title}\n`);

const pages = [
  page('README.md', 'Home'),
  page('whats-new-4.0.md', 'What is new'),
  page('di/README.md', '@spinajs/di'),
  page('di/10-tenth.md', 'Tenth'),
  page('di/02-second.md', 'Second'),
  page('di/appendix.md', 'Appendix'),
  page('di/deep/README.md', 'Deep'),
  page('di/deep/01-inner.md', 'Inner'),
  page('upgrading/4.0.md', 'Upgrading'),
  page('zeta/README.md', 'Zeta'),
  page('beta/01-only.md', 'Only'),
];

const packageFolders = new Set(['di', 'beta', 'zeta']);

const groups: IndexGroup[] = [
  { label: 'Start here', members: [{ kind: 'page', sourcePath: 'whats-new-4.0.md' }, { kind: 'package', name: 'upgrading', description: undefined, packageKind: undefined }] },
  { label: 'Core', members: [{ kind: 'package', name: 'di', description: 'Container', packageKind: 'Core' }, { kind: 'package', name: 'gone', description: undefined, packageKind: undefined }] },
];

describe('buildSidebar', () => {
  it('mirrors the index groups and orders pages by number prefix', () => {
    expect(buildSidebar(pages, groups, packageFolders).slice(0, 3)).toEqual([
      { label: 'Home', link: '/' },
      { label: 'Start here', items: [{ label: 'What is new', link: '/whats-new-4.0/' }, { label: 'upgrading', collapsed: true, items: [{ label: 'Upgrading', link: '/upgrading/4.0/' }] }] },
      {
        label: 'Core',
        items: [
          {
            label: 'di',
            collapsed: true,
            items: [
              { label: 'Overview', link: '/di/' },
              { label: 'Second', link: '/di/02-second/' },
              { label: 'Tenth', link: '/di/10-tenth/' },
              { label: 'Appendix', link: '/di/appendix/' },
              { label: 'deep', collapsed: true, items: [{ label: 'Overview', link: '/di/deep/' }, { label: 'Inner', link: '/di/deep/01-inner/' }] },
            ],
          },
        ],
      },
    ]);
  });

  it('puts a package folder missing from the index into Other instead of failing', () => {
    expect(buildSidebar(pages, groups, packageFolders).at(-1)).toEqual({
      label: 'Other',
      items: [
        { label: 'beta', collapsed: true, items: [{ label: 'Only', link: '/beta/01-only/' }] },
        { label: 'zeta', collapsed: true, items: [{ label: 'Overview', link: '/zeta/' }] },
      ],
    });
  });

  it('builds without any index groups', () => {
    const sidebar = buildSidebar(pages, [], packageFolders);
    expect(sidebar.map((item) => item.label)).toEqual(['Home', 'Other']);
  });

  it('labels a guide folder with its overview title and a package folder with its name', () => {
    const guidePages = [page('examples/README.md', 'Examples'), page('examples/01-di.md', 'Dependency injection'), page('alpha/README.md', '`@spinajs/alpha`')];
    expect(buildSidebar(guidePages, [], new Set(['alpha']))).toMatchObject([{ label: 'Other', items: [{ label: 'alpha' }, { label: 'Examples' }] }]);
    const startHere: IndexGroup[] = [{ label: 'Start here', members: [{ kind: 'package', name: 'examples', description: undefined, packageKind: undefined }] }];
    expect(buildSidebar(guidePages, startHere, new Set(['alpha']))).toMatchObject([
      { label: 'Start here', items: [{ label: 'Examples' }] },
      { label: 'Other', items: [{ label: 'alpha' }] },
    ]);
  });
});
