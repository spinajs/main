import type { StarlightRouteData } from '@astrojs/starlight/route-data';
import { parseMarkdown, resolveDocLink, type DocFileInfo } from '@docs-platform/model/content-rules';
import { INDEX_SOURCE, parseIndexGroups, sectionPages, type IndexGroup } from '@docs-platform/model/index-groups';
import { parseFeatureGroups } from '@docs-platform/model/package-readme';
import { DIAGNOSTICS_INDEX } from '@docs-platform/model/page-template';
import { slug } from 'github-slugger';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { tabOf, type TabId } from './tabs.ts';

type StarlightSidebar = StarlightRouteData['sidebar'];

export interface SidebarGroup {
  /** Undefined for the pages above the first label. */
  label: string | undefined;
  pages: DocFileInfo[];
  /** Below the pages. A section is a link with the number of its pages, or on one of them the list of these pages. */
  sections?: SidebarSection[];
}

export interface SidebarSection {
  label: string;
  url: string;
  pages: DocFileInfo[];
}

export interface Sidebar {
  groups: SidebarGroup[];
  /** The pages that previous and next lead through: those that open this sidebar. */
  order: DocFileInfo[];
  /** Only in the sidebar of a package. The area is its section in `docs/README.md`. */
  package?: { name: string; area: string | undefined };
}

const GUIDES = 'Guides';
const RECIPES = 'Recipes';
const NOT_IN_TABLE = 'More';

/** One sidebar per tab and one per package. `markdown` holds the source of each page by its path. */
export function buildSidebars(pages: readonly DocFileInfo[], markdown: ReadonlyMap<string, string>): Map<string, Sidebar> {
  const index = markdown.get(INDEX_SOURCE) ?? '';
  const areas = parseIndexGroups(index);
  const guides = sectionPages(index, GUIDES);
  const guideSet = new Set(guides);
  const tab = (page: DocFileInfo): TabId => tabOf(page, guideSet);
  const inTab = Map.groupBy(
    pages.filter((page) => page.sourcePath !== INDEX_SOURCE),
    tab,
  );
  const sidebars = new Map<string, Sidebar>();
  for (const [id, own] of inTab) {
    if (id === 'packages') continue;
    const codes = own.find((page) => page.sourcePath === DIAGNOSTICS_INDEX);
    if (codes !== undefined) {
      sidebars.set(sidebarKey(id, ''), toolingSidebar(own, codes, markdown.get(DIAGNOSTICS_INDEX) ?? ''));
      continue;
    }
    const groups = tabGroups(own, guides, areas);
    sidebars.set(sidebarKey(id, ''), { groups, order: groups.flatMap((group) => group.pages) });
  }
  const folders = Map.groupBy(pages, (page) => page.package);
  for (const folder of new Set(inTab.get('packages')?.map((page) => page.package))) {
    sidebars.set(sidebarKey('packages', folder), packageSidebar(folder, folders.get(folder) ?? [], tab, markdown.get(`${folder}/README.md`) ?? '', areas));
  }
  return sidebars;
}

export function sidebarKey(tab: TabId, folder: string): string {
  return tab === 'packages' ? `packages/${folder}` : tab;
}

/** The feature table of the README sets the groups and the order. */
function packageSidebar(folder: string, pages: readonly DocFileInfo[], tab: (page: DocFileInfo) => TabId, readme: string, areas: readonly IndexGroup[]): Sidebar {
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
    // The compiler has more than 100 pages in that tab.
    sorted.filter((page) => tab(page) !== 'tooling'),
  );
  const area = areas.find(({ members }) => members.some((member) => member.kind === 'package' && member.name === folder))?.label;
  return {
    groups: [...groups].map(([label, own]) => ({ label, pages: own })),
    order: [...groups.values()].flat().filter((page) => tab(page) === 'packages'),
    package: { name: overview?.title ?? folder, area },
  };
}

/** The codes stand under the headings of their index. The landing page of the tab is the link above the list. */
function toolingSidebar(pages: readonly DocFileInfo[], index: DocFileInfo, markdown: string): Sidebar {
  const bySource = new Map(pages.map((page) => [page.sourcePath, page]));
  const sections: SidebarSection[] = [];
  for (const node of parseMarkdown(markdown).children) {
    if (node.type === 'heading' && node.depth === 2) {
      const label = toString(node);
      sections.push({ label, url: `${index.url}#${slug(label)}`, pages: [] });
    } else if (node.type === 'table') {
      visit(node, 'link', ({ url }) => {
        const target = resolveDocLink(index.sourcePath, url);
        const page = target.kind === 'doc' ? bySource.get(target.sourcePath) : undefined;
        if (page !== undefined) sections.at(-1)?.pages.push(page);
      });
    }
  }
  const byPrefix = sections.filter((section) => section.pages.length > 0);
  const listed = byPrefix.flatMap((section) => section.pages);
  const [codes, others] = [pages.filter((page) => folderOf(page) === folderOf(index) && page !== index), pages.filter((page) => folderOf(page) !== folderOf(index))];
  const missing = codes.filter((page) => !listed.includes(page));
  const landing = others.filter((page) => folderOf(page) === '');
  const main = [index, ...others.filter((page) => !landing.includes(page))];
  return {
    groups: [{ label: 'Diagnostics', pages: main }, { label: 'By prefix', pages: [], sections: byPrefix }, ...(missing.length === 0 ? [] : [{ label: NOT_IN_TABLE, pages: missing }])],
    order: [...landing, ...main, ...listed, ...missing],
  };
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

export function toStarlight({ groups, order }: Sidebar, current: string): Pick<StarlightRouteData, 'sidebar' | 'pagination'> {
  const links = (pages: readonly DocFileInfo[]): StarlightSidebar => pages.map((page) => link(page, isOverview(page) ? 'Overview' : page.title, current));
  const sidebar = groups.flatMap(({ label, pages, sections = [] }): StarlightSidebar => {
    const entries = [...links(pages), ...sections.map((section) => sectionEntry(section, links(section.pages)))];
    return label === undefined ? entries : [{ type: 'group', label, entries, collapsed: false, badge: undefined }];
  });
  const place = order.findIndex((page) => page.sourcePath === current);
  const neighbour = (page: DocFileInfo | undefined): StarlightRouteData['pagination']['prev'] => page && link(page, page.title, current);
  return { sidebar, pagination: place === -1 ? { prev: undefined, next: undefined } : { prev: neighbour(order[place - 1]), next: neighbour(order[place + 1]) } };
}

function sectionEntry({ label, url }: SidebarSection, entries: StarlightSidebar): StarlightSidebar[number] {
  const badge = { text: String(entries.length), variant: 'default' as const, class: 'count' };
  if (entries.some((entry) => entry.type === 'link' && entry.isCurrent)) return { type: 'group', label, entries, collapsed: false, badge };
  return { type: 'link', label, href: url, isCurrent: false, badge, attrs: {} };
}

/** The section with the page, such as the prefix of a diagnostic code. */
export function sectionOf({ groups }: Sidebar, current: string): SidebarSection | undefined {
  return groups.flatMap(({ sections = [] }) => sections).find(({ pages }) => pages.some((page) => page.sourcePath === current));
}

/** Where the link above the list goes. */
export function backLink(sidebar: Sidebar, current: string): { label: string; url: string } | undefined {
  const { package: owner, groups, order } = sidebar;
  if (owner !== undefined) return { label: 'All packages', url: '/packages/' };
  const isCode = sectionOf(sidebar, current) !== undefined;
  const target = order.find((page) => (isCode ? page.sourcePath === DIAGNOSTICS_INDEX : folderOf(page) === ''));
  return groups.every(({ sections }) => sections === undefined) || target === undefined ? undefined : { label: target.title, url: target.url };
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
