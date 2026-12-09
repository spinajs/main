import type { Manifest, ServiceEntry } from '@spinajs/manifest';

/** Every service under each token it is registered as, in manifest order. */
export function servicesByToken(manifest: Manifest): Map<string, ServiceEntry[]> {
  const out = new Map<string, ServiceEntry[]>();
  for (const s of manifest.services) for (const key of s.registeredAs) out.set(key, [...(out.get(key) ?? []), s]);
  return out;
}
