import { GENERAL_PACKAGE, routeOf, type DocFileInfo } from '@docs-platform/model/content-rules';
import type { DocMeta } from '../content/doc-meta.ts';

export type TabId = 'docs' | 'packages' | 'examples' | 'tooling' | 'whats-new';

export interface Tab {
  id: TabId;
  label: string;
  url: string;
}

export const TAB_LABELS: Readonly<Record<TabId, string>> = { docs: 'Docs', packages: 'Packages', examples: 'Examples', tooling: 'Tooling', 'whats-new': "What's new" };

/** The scopes of the search window, also its groups. `hit` is the label of a page in the list. */
export const SEARCH_SCOPES = {
  docs: { label: 'Docs', hit: 'Doc' },
  packages: { label: 'Packages', hit: 'Pkg' },
  examples: { label: 'Examples', hit: 'Ex' },
  diagnostics: { label: 'Diagnostics', hit: 'Diag' },
} as const;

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

/** "Packages" holds only the overview page of each package; its other pages are in "Docs". */
export function scopeOf(page: Pick<DocMeta, 'sourcePath' | 'pageTemplate'>, tab: TabId): keyof typeof SEARCH_SCOPES {
  if (page.pageTemplate === 'package') return 'packages';
  if (page.sourcePath.startsWith(TOOLING_FOLDER)) return 'diagnostics';
  return tab === 'examples' ? 'examples' : 'docs';
}

/** The tabs whose landing page is in `pageIds`, in reading order. `whatsNew` is the path of the What's new page to open. */
export function visibleTabs(pageIds: ReadonlySet<string>, whatsNew: string | undefined): Tab[] {
  const landings: [TabId, string | undefined][] = [
    ['docs', 'getting-started'],
    ['packages', 'packages'],
    ['examples', 'examples'],
    ['tooling', 'tooling'],
    ['whats-new', whatsNew === undefined ? undefined : routeOf(whatsNew).id],
  ];
  return landings.flatMap(([id, landing]) => (landing !== undefined && pageIds.has(landing) ? [{ id, label: TAB_LABELS[id], url: `/${landing}/` }] : []));
}
