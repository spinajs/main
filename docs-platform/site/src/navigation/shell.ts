import { INDEX_SOURCE, sectionPages } from '@docs-platform/model/index-groups';
import { getCollection, getEntry } from 'astro:content';
import { readDocMeta } from '../content/doc-meta.ts';
import { readSiteSettings } from '../env.ts';
import { tabOf, visibleTabs, type TabId } from './tabs.ts';

// What the header, the phone menu and the footer share.
export const { repoUrl } = readSiteSettings(process.env, process.cwd());

const guides = new Set(sectionPages((await getEntry('raw', INDEX_SOURCE))?.body ?? '', 'Guides'));

/** The tabs of this build. A landing page made in `src/pages/` has no docs entry, so its id has to be added here. */
export const siteTabs = visibleTabs(new Set((await getCollection('docs')).map((entry) => entry.id)));

/** `undefined` on a page that is not made from a file in `docs/`, such as the 404 page. */
export function currentTab(entryData: unknown): TabId | undefined {
  const meta = readDocMeta(entryData);
  return meta === undefined ? undefined : tabOf(meta, guides);
}
