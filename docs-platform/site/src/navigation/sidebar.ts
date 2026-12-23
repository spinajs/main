import type { StarlightRouteData } from '@astrojs/starlight/route-data';
import type { DocFileInfo } from '@docs-platform/model/content-rules';
import { INDEX_SOURCE, parseIndexGroups, sectionPages, type IndexGroup } from '@docs-platform/model/index-groups';
import { parseFeatureGroups } from '@docs-platform/model/package-readme';
import { tabOf, type TabId } from './tabs.ts';

type StarlightSidebar = StarlightRouteData['sidebar'];

export interface SidebarGroup {
  /** Undefined for the pages above the first label. */
  label: string | undefined;
  pages: DocFileInfo[];
}

export interface Sidebar {
  groups: SidebarGroup[];
  /** Only in the sidebar of a package. The area is its section in `docs/README.md`. */
  package?: { name: string; area: string | undefined };
}

const GUIDES = 'Guides';
const RECIPES = 'Recipes';
const NOT_IN_TABLE = 'More';
/** A longer group, such as the diagnostic codes, is open only on its own pages. */
const MAX_OPEN = 30;

/** One sidebar per tab and one per package. `markdown` holds the source of each page by its path. */
export function buildSidebars(pages: readonly DocFileInfo[], markdown: ReadonlyMap<string, string>): Map<string, Sidebar> {
  const index = markdown.get(INDEX_SOURCE) ?? '';
  const areas = parseIndexGroups(index);
  const guides = sectionPages(index, GUIDES);
  const guideSet = new Set(guides);
  const inTab = Map.groupBy(
    pages.filter((page) => page.sourcePath !== INDEX_SOURCE),
    (page) => tabOf(page, guideSet),
  );
  const sidebars = new Map<string, Sidebar>();
  for (const [tab, own] of inTab) {
    if (tab !== 'packages') sidebars.set(sidebarKey(tab, ''), { groups: tabGroups(own, guides, areas) });
  }
  // The compiler has more than 100 pages in the tab "Tooling". Its own sidebar shows those that its README links.
  const tooling = new Set(inTab.get('tooling'));
  const folders = Map.groupBy(pages, (page) => page.package);
  for (const folder of new Set(inTab.get('packages')?.map((page) => page.package))) {
    sidebars.set(sidebarKey('packages', folder), packageSidebar(folder, folders.get(folder) ?? [], tooling, markdown.get(`${folder}/README.md`) ?? '', areas));
  }
  return sidebars;
}

export function sidebarKey(tab: TabId, folder: string): string {
  return tab === 'packages' ? `packages/${folder}` : tab;
}

/** The feature table of the README sets the groups and the order. Pages in `elsewhere` appear only when it links them. */
function packageSidebar(folder: string, pages: readonly DocFileInfo[], elsewhere: ReadonlySet<DocFileInfo>, readme: string, areas: readonly IndexGroup[]): Sidebar {
  const sourcePath = `${folder}/README.md`;
  const isRecipe = (page: DocFileInfo): boolean => page.sourcePath.startsWith(`${folder}/recipes/`);
  const sorted = [...pages].sort(byFileOrder);
  const bySource = new Map(sorted.filter((page) => !isRecipe(page)).map((page) => [page.sourcePath, page]));
  const overview = bySource.get(sourcePath);
  const features = parseFeatureGroups({ sourcePath, markdown: readme });

  const placed = new Set<DocFileInfo>();
  const groups = new Map<string | undefined, DocFileInfo[]>();
  const place = (label: string | undefined, candidates: readonly DocFileInfo[]): void => {
    const added = [...new Set(candidates)].filter((page) => !placed.has(page));
    for (const page of added) placed.add(page);
    if (added.length > 0) groups.set(label, [...(groups.get(label) ?? []), ...added]);
  };
  place(undefined, overview === undefined ? [] : [overview]);
  for (const { label, rows } of features) {
    place(
      label,
      rows.flatMap(({ target }) => (target?.kind === 'doc' ? (bySource.get(target.sourcePath) ?? []) : [])),
    );
  }
  place(RECIPES, sorted.filter(isRecipe));
  place(
    features.length === 0 ? undefined : NOT_IN_TABLE,
    sorted.filter((page) => !elsewhere.has(page)),
  );
  const area = areas.find(({ members }) => members.some((member) => member.kind === 'package' && member.name === folder))?.label;
  return { groups: [...groups].map(([label, own]) => ({ label, pages: own })), package: { name: overview?.title ?? folder, area } };
}

/** Each folder with a README in this tab is a group. The order is that of `docs/README.md`, inside a folder that of the file names. */
function tabGroups(pages: readonly DocFileInfo[], guides: readonly string[], areas: readonly IndexGroup[]): SidebarGroup[] {
  const members = areas.flatMap((area) => area.members);
  const order = [...members.flatMap((member) => (member.kind === 'page' ? [member.sourcePath] : [])), ...guides, ...members.flatMap((member) => (member.kind === 'package' ? [member.name] : []))];
  const rank = (page: DocFileInfo): number => {
    const place = order.findIndex((entry) => entry === page.sourcePath || entry === page.package);
    return place === -1 ? order.length : place;
  };
  const folderTitles = new Map(pages.filter(isOverview).map((page) => [folderOf(page), page.title]));
  const sorted = [...pages].sort((a, b) => rank(a) - rank(b) || byFileOrder(a, b));
  return [...Map.groupBy(sorted, (page) => (guides.includes(page.sourcePath) ? GUIDES : folderTitles.get(folderOf(page))))].map(([label, own]) => ({ label, pages: own }));
}

export function toStarlight(groups: readonly SidebarGroup[], current: string): Pick<StarlightRouteData, 'sidebar' | 'pagination'> {
  const sidebar = groups.flatMap(({ label, pages }): StarlightSidebar => {
    const links = pages.map((page) => link(page, isOverview(page) ? 'Overview' : page.title, current));
    return label === undefined ? links : [{ type: 'group', label, entries: links, collapsed: links.length > MAX_OPEN, badge: undefined }];
  });
  const pages = groups.flatMap((group) => group.pages);
  const place = pages.findIndex((page) => page.sourcePath === current);
  const neighbour = (page: DocFileInfo | undefined): StarlightRouteData['pagination']['prev'] => page && link(page, page.title, current);
  return { sidebar, pagination: place === -1 ? { prev: undefined, next: undefined } : { prev: neighbour(pages[place - 1]), next: neighbour(pages[place + 1]) } };
}

function link(page: DocFileInfo, label: string, current: string): Extract<StarlightSidebar[number], { type: 'link' }> {
  return { type: 'link', label, href: page.url, isCurrent: page.sourcePath === current, badge: undefined, attrs: {} };
}

/** The README first, then by number, then pages without a number. */
function byFileOrder(a: DocFileInfo, b: DocFileInfo): number {
  return fileNumber(a) - fileNumber(b) || a.sourcePath.localeCompare(b.sourcePath);
}

function fileNumber(page: DocFileInfo): number {
  if (isOverview(page)) return -1;
  const digits = /^\d+(?=-)/.exec(page.sourcePath.slice(page.sourcePath.lastIndexOf('/') + 1))?.[0];
  return digits === undefined ? Number.MAX_SAFE_INTEGER : Number(digits);
}

function isOverview(page: DocFileInfo): boolean {
  return page.sourcePath.endsWith('/README.md');
}

function folderOf(page: DocFileInfo): string {
  return page.sourcePath.slice(0, Math.max(page.sourcePath.lastIndexOf('/'), 0));
}
