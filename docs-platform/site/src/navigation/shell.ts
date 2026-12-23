import { readFrameworkVersion } from '@docs-platform/model/framework-version';
import { INDEX_SOURCE, sectionPages } from '@docs-platform/model/index-groups';
import type { PackageFacts } from '@docs-platform/model/package-facts';
import { releaseLine, whatsNewPages } from '@docs-platform/model/release-line';
import { getCollection, getEntry } from 'astro:content';
import { readDocMeta } from '../content/doc-meta.ts';
import { readSiteSettings } from '../env.ts';
import { tabOf, visibleTabs, type TabId } from './tabs.ts';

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

const guides = new Set(sectionPages((await getEntry('raw', INDEX_SOURCE))?.body ?? '', 'Guides'));

/** The tabs of this build. A landing page made in `src/pages/` has no docs entry, so its id has to be added here. */
export const siteTabs = visibleTabs(new Set((await getCollection('docs')).map((entry) => entry.id)), release?.whatsNew);

/** `undefined` on a page that is not made from a file in `docs/`, such as the 404 page. */
export function currentTab(entryData: unknown): TabId | undefined {
  const meta = readDocMeta(entryData);
  return meta === undefined ? undefined : tabOf(meta, guides);
}
