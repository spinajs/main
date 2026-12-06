export function normalizePageId(input: string, siteOrigin: string): string {
  let id = input.trim();
  if (id.startsWith(siteOrigin)) id = id.slice(siteOrigin.length);
  id = id
    .replace(/[?#].*$/, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/^docs\//, '')
    .replace(/\.md$/, '')
    .replace(/(^|\/)README$/, '');
  return id === '' ? 'index' : id;
}

export function sectionKey(input: string): { slug: string; loose: string } {
  const slug = input.trim().replace(/^#/, '').toLowerCase();
  return { slug, loose: slug.replace(/[^\p{L}\p{N}]+/gu, '') };
}
