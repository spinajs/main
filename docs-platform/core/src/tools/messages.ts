import type { DocPage, DocsStore } from '../store/types.ts';
import { closestMatches } from './suggest.ts';

export function unknownPageMessage(id: string, store: DocsStore): string {
  const byName = closestMatches(id, [...store.pages()].map((page) => page.id), 3);
  const bySearch = store.search(id.replace(/[/_.-]+/g, ' '), { limit: 5 }).map((hit) => hit.pageId);
  const suggestions = [...new Set([...byName, ...bySearch])].slice(0, 5);
  return (
    `Unknown page id "${id}". Closest page ids: ${suggestions.join(', ')}. ` +
    'Ids look like "di/01-registering-services", "di" (a package README) or "docs" (the docs home); use search_docs to find pages by topic.'
  );
}

export function unknownSectionMessage(page: DocPage, section: string): string {
  const slugs = page.sections.map((info) => info.slug).filter((slug) => slug !== '');
  return (
    `Page "${page.id}" has no section "${section}". Closest sections: ${closestMatches(section, slugs, 5).join(', ')}. ` +
    `All sections: ${slugs.slice(0, 100).join(', ')}`
  );
}

export function unknownPackageMessage(name: string, store: DocsStore): string {
  const names = store.listPackages().map((pkg) => pkg.package);
  return `Unknown package "${name}". Closest packages: ${closestMatches(name, names, 5).join(', ')}. Call list_packages for all of them.`;
}
