import { GENERAL_PACKAGE, type DocFileInfo } from '@docs-platform/model/content-rules';

export type TabId = 'docs' | 'packages' | 'examples' | 'tooling' | 'whats-new';

export interface Tab {
  id: TabId;
  label: string;
  url: string;
}

/** The folders of `docs/` that are no package. */
const FOLDER_TABS: ReadonlyMap<string, TabId> = new Map([
  [GENERAL_PACKAGE, 'docs'],
  ['integrations', 'docs'],
  ['migrating', 'docs'],
  ['examples', 'examples'],
  ['recipes', 'examples'],
]);
const TOOLING_PAGES: readonly string[] = ['tooling.md', 'compiler/doctor.md'];
const TOOLING_FOLDER = 'compiler/diagnostics/';
const WHATS_NEW = 'whats-new-';

/** The one tab a page belongs to. `guides` are the paths listed under `## Guides` in `docs/README.md`. */
export function tabOf(page: Pick<DocFileInfo, 'sourcePath' | 'package'>, guides: ReadonlySet<string>): TabId {
  const { sourcePath } = page;
  if (TOOLING_PAGES.includes(sourcePath) || sourcePath.startsWith(TOOLING_FOLDER)) return 'tooling';
  if (sourcePath.startsWith(WHATS_NEW)) return 'whats-new';
  if (guides.has(sourcePath)) return 'docs';
  return FOLDER_TABS.get(page.package) ?? 'packages';
}

/** The tabs whose landing page is in `pageIds`, in reading order. */
export function visibleTabs(pageIds: ReadonlySet<string>): Tab[] {
  const newest = [...pageIds].filter((id) => id.startsWith(WHATS_NEW)).sort(new Intl.Collator('en', { numeric: true }).compare).at(-1);
  const tabs: { id: TabId; label: string; landing: string | undefined }[] = [
    { id: 'docs', label: 'Docs', landing: 'getting-started' },
    { id: 'packages', label: 'Packages', landing: 'packages' },
    { id: 'examples', label: 'Examples', landing: 'examples' },
    { id: 'tooling', label: 'Tooling', landing: 'tooling' },
    { id: 'whats-new', label: "What's new", landing: newest },
  ];
  return tabs.flatMap(({ id, label, landing }) => (landing !== undefined && pageIds.has(landing) ? [{ id, label, url: `/${landing}/` }] : []));
}
