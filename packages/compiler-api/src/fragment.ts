import { readFileSync } from 'node:fs';
import { MANIFEST_VERSION, validateFragment, type ManifestFragment } from '@spinajs/manifest';

/** The fragment at `path`; `undefined` when the file is missing, is not JSON, has another manifest version or does not validate. */
export function readFragment(path: string): ManifestFragment | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
  const version = (value as { manifestVersion?: unknown } | null)?.manifestVersion;
  return version === MANIFEST_VERSION && validateFragment(value).length === 0 ? (value as ManifestFragment) : undefined;
}
