import { routeOf } from '@docs-platform/model/content-rules';
import { getCollection } from 'astro:content';
import { readDocMeta } from '../content/doc-meta.ts';
import { currentTab } from './shell.ts';
import { buildSidebars, sidebarKey, type Sidebar } from './sidebar.ts';

const pages = (await getCollection('docs')).flatMap(({ data }) => {
  const meta = readDocMeta(data);
  return meta === undefined ? [] : [{ ...routeOf(meta.sourcePath), title: data.title }];
});
const sidebars = buildSidebars(pages, new Map((await getCollection('raw')).map(({ id, body }) => [id, body ?? ''])));

/** `undefined` on a page that is not made from a file in `docs/`. */
export function currentSidebar(entry: { id: string; data: unknown }): Sidebar | undefined {
  const tab = currentTab(entry);
  return tab && sidebars.get(sidebarKey(tab, readDocMeta(entry.data)?.package ?? ''));
}
