import { readPackedFiles, type PackedFileSource } from '../pack/packed-source.ts';
import { createDocsStore, type LoadedDocs } from './memory-store.ts';

export interface ManifestOverrides {
  siteOrigin?: string;
  commit?: string;
}

export async function loadPackedDocs(read: PackedFileSource, overrides: ManifestOverrides = {}): Promise<LoadedDocs> {
  const { manifest, pages, searchIndexJson } = await readPackedFiles(read);
  return createDocsStore(
    {
      ...manifest,
      siteOrigin: (overrides.siteOrigin ?? manifest.siteOrigin).replace(/\/+$/, ''),
      commit: overrides.commit ?? manifest.commit,
    },
    pages,
    searchIndexJson,
  );
}
