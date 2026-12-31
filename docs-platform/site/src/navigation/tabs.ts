import { GENERAL_PACKAGE, routeOf, type DocFileInfo } from '@docs-platform/model/content-rules';

export type TabId = 'docs' | 'packages' | 'examples' | 'tooling' | 'whats-new';

export interface Tab {
  id: TabId;
  label: string;
  url: string;
}

export const TAB_LABELS: Readonly<Record<TabId, string>> = { docs: 'Docs', packages: 'Packages', examples: 'Examples', tooling: 'Tooling', 'whats-new': "What's new" };

/** The scopes of the search window. A page is in the scope of its tab; the other tabs are found under "All". */
export const SEARCH_SCOPES = ['docs', 'packages', 'examples'] as const satisfies readonly TabId[];

/** The label of a search hit, by the tab of its page. The overview page of a package has its own, "Pkg". */
export const HIT_LABELS: Readonly<Record<TabId, string>> = { docs: 'Doc', packages: 'Doc', examples: 'Ex', tooling: 'Tool', 'whats-new': 'New' };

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
