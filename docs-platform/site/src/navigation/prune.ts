import type { StarlightRouteData } from '@astrojs/starlight/route-data';

type SidebarEntry = StarlightRouteData['sidebar'][number];
type SidebarLink = Extract<SidebarEntry, { type: 'link' }>;

/** The full tree of ~1000 links on each of ~1000 pages would dominate page weight and dist size. */
export function pruneSidebar(entries: readonly SidebarEntry[]): SidebarEntry[] {
  return entries.map((entry) => (entry.type === 'group' ? { ...entry, entries: entry.entries.map(collapsePackage) } : entry));
}

function collapsePackage(entry: SidebarEntry): SidebarEntry {
  if (entry.type !== 'group' || containsCurrent(entry)) return entry;
  const first = firstLink(entry);
  return first === undefined ? entry : { ...first, label: entry.label, isCurrent: false };
}

function containsCurrent(entry: SidebarEntry): boolean {
  return entry.type === 'link' ? entry.isCurrent : entry.entries.some(containsCurrent);
}

function firstLink(entry: SidebarEntry): SidebarLink | undefined {
  if (entry.type === 'link') return entry;
  for (const child of entry.entries) {
    const found = firstLink(child);
    if (found !== undefined) return found;
  }
  return undefined;
}
