import { readFrameworkVersion } from '@docs-platform/model/framework-version';
import { INDEX_SOURCE, sectionPages } from '@docs-platform/model/index-groups';
import { parseIndexPage, START_SECTION } from '@docs-platform/model/index-page';
import type { PackageFacts } from '@docs-platform/model/package-facts';
import { releaseLine, whatsNewPages } from '@docs-platform/model/release-line';
import { getCollection, getEntry } from 'astro:content';
import { readDocMeta } from '../content/doc-meta.ts';
import { readSiteSettings } from '../env.ts';
import { searchPlace, underTab, type Crumb } from './breadcrumb.ts';
import { scopeOf, SEARCH_SCOPES, TAB_LABELS, tabOf, visibleTabs, type TabId } from './tabs.ts';

// What the header, the phone menu and the footer share.
const settings = readSiteSettings(process.env, process.cwd());
export const { repoUrl } = settings;

const version = await readFrameworkVersion(settings.repoRoot);
const sourcePaths = (await getCollection('raw')).map((entry) => entry.id);

/** The version these docs are for, and whether npm has it. `undefined` when `docs/` has no What's new page. */
export const release = releaseLine(version, sourcePaths);

/** The What's new pages, newest first. */
export const whatsNew = whatsNewPages(version, sourcePaths);

// Before 4.0.0 npm has only 3.x, which these docs do not describe.
const onNpm = release?.state === 'released';
export const npmOrgUrl = onNpm ? 'https://www.npmjs.com/org/spinajs' : undefined;

export function npmUrl(facts: PackageFacts): string | undefined {
  return onNpm && !facts.private ? `https://www.npmjs.com/package/${facts.name}` : undefined;
}

const index = (await getEntry('raw', INDEX_SOURCE))?.body ?? '';
const guides = new Set(sectionPages(index, 'Guides'));

/** Landing pages made in `src/pages/`: they have no docs entry. */
const ASTRO_LANDINGS = ['packages'];

/** The tabs of this build. */
export const siteTabs = visibleTabs(new Set([...(await getCollection('docs')).map((entry) => entry.id), ...ASTRO_LANDINGS]), release?.whatsNew);

/** `undefined` on a page that is neither made from a file in `docs/` nor the landing page of a tab, such as the 404 page. */
export function currentTab(entry: { id: string; data: unknown }): TabId | undefined {
  const meta = readDocMeta(entry.data);
  return meta === undefined ? siteTabs.find(({ url }) => url === `/${entry.id}/`)?.id : tabOf(meta, guides);
}

/** The breadcrumb of a page from `docs/`, without the page itself. */
export function placesAbove(entry: { id: string; data: unknown }): Crumb[] {
  const meta = readDocMeta(entry.data);
  const tabId = currentTab(entry);
  if (meta === undefined || tabId === undefined) return [];
  const tab: Crumb = siteTabs.find(({ id }) => id === tabId) ?? { label: TAB_LABELS[tabId] };
  // The page that opens a tab would link to itself.
  const first: Crumb = tab.url === `/${entry.id}/` ? { label: tab.label } : tab;
  // The sidebar of a tool page does not show its package either; the chip below the lead links to it.
  return underTab(first, meta.breadcrumb, tabId === 'tooling' ? `/${meta.package}/` : tab.url);
}

/** What the search window shows of a page. */
export function searchHit(entry: { id: string; data: { title: string } }): { scope: string; type: string; title: string; place: string } | undefined {
  const meta = readDocMeta(entry.data);
  const tabId = currentTab(entry);
  if (meta === undefined || tabId === undefined) return undefined;
  const scope = scopeOf(meta, tabId);
  return { scope, type: SEARCH_SCOPES[scope].hit, title: entry.data.title, place: searchPlace(placesAbove(entry)) };
}

const START_HITS = 4;
const startPages = parseIndexPage(index).pages.filter(({ section }) => section === START_SECTION).slice(0, START_HITS);

/** The first pages of "Start here" in `docs/README.md`, for a search window without a query. */
export const startHits = (await Promise.all(startPages.map(async ({ href }) => ({ href, entry: await getEntry('docs', href.slice(1, -1)) })))).flatMap(({ href, entry }) => {
  const hit = entry && searchHit(entry);
  return hit === undefined ? [] : [{ ...hit, url: href }];
});
