import type { DocFileInfo } from '@docs-platform/model/content-rules';
import type { IndexGroup } from '@docs-platform/model/index-groups';

export interface Crumb {
  label: string;
  /** Missing for an area, and when nothing is published at that place: a folder without README, a tab without landing page. */
  url?: string;
}

/** The places above a page: its area in docs/README.md, then its folders. The page itself is not in the list. */
export function breadcrumbOf(page: DocFileInfo, pagesById: ReadonlyMap<string, DocFileInfo>, groups: readonly IndexGroup[]): Crumb[] {
  const names = page.sourcePath.split('/').slice(0, -1);
  const folders = names
    .map((name, index) => ({ name, id: names.slice(0, index + 1).join('/') }))
    .filter(({ id }) => id !== page.id)
    .map(({ name, id }): Crumb => {
      const overview = pagesById.get(id);
      return overview === undefined ? { label: name } : { label: overview.title, url: overview.url };
    });
  const area = groups.find((group) => group.members.some((member) => (member.kind === 'page' ? member.sourcePath === page.sourcePath : member.name === page.package)))?.label;
  // The area "Recipes" holds only the folder with the title "Recipes".
  const next = folders[0]?.label ?? page.title;
  return area === undefined || area === next ? folders : [{ label: area }, ...folders];
}

/** Puts the tab in place of all places down to `replaced`. That is the folder of its landing page, such as `examples/`, or a package whose tool pages are in the tab. */
export function underTab(tab: Crumb, above: readonly Crumb[], replaced = tab.url): Crumb[] {
  return [tab, ...above.slice(above.findIndex(({ url }) => url !== undefined && url === replaced) + 1)];
}

/** The place of a page in a search hit, which has less room: an area is left out when a package follows it. */
export function searchPlace(above: readonly Crumb[]): string {
  return above
    .filter(({ url }, index) => index === 0 || index === above.length - 1 || url !== undefined)
    .map(({ label }) => label)
    .join(' / ');
}
