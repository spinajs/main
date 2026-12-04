import { MANIFEST_PATH, PACK_FORMAT_VERSION, type PackedManifest, type PackedPage } from './format.ts';

/** Reads one packed file by name; the Worker maps it to static assets, the local host to a cache folder. */
export type PackedFileSource = (path: string) => Promise<string>;

export interface PackedFiles {
  manifest: PackedManifest;
  pages: PackedPage[];
  searchIndexJson: string;
}

export async function readPackedFiles(read: PackedFileSource): Promise<PackedFiles> {
  const manifest = parseManifest(await read(MANIFEST_PATH));
  const [chunks, searchIndexJson] = await Promise.all([
    Promise.all(manifest.pageChunks.map(async (path) => parsePageChunk(await read(path), path))),
    read(manifest.searchIndex),
  ]);
  return { manifest, pages: chunks.flat(), searchIndexJson };
}

export function inMemoryPackedSource(files: ReadonlyMap<string, string>): PackedFileSource {
  return (path) => {
    const text = files.get(path);
    return text === undefined ? Promise.reject(new Error(`Packed docs file "${path}" is missing`)) : Promise.resolve(text);
  };
}

export function parseManifest(text: string): PackedManifest {
  const value: unknown = JSON.parse(text);
  if (!isPackedManifest(value)) throw new Error('Docs index manifest has an unsupported format; rebuild the index');
  return value;
}

export function parsePageChunk(text: string, path: string): PackedPage[] {
  const value: unknown = JSON.parse(text);
  if (isArrayOf(value, isPackedPage)) return value;
  throw new Error(`Docs index chunk "${path}" has an unsupported format`);
}

export function isPackedManifest(value: unknown): value is PackedManifest {
  return (
    isRecord(value) &&
    value['formatVersion'] === PACK_FORMAT_VERSION &&
    isString(value['commit']) &&
    isString(value['generatedAt']) &&
    isString(value['siteOrigin']) &&
    Array.isArray(value['packages']) &&
    isArrayOf(value['pageChunks'], isString) &&
    isString(value['searchIndex']) &&
    typeof value['pageCount'] === 'number' &&
    typeof value['sectionCount'] === 'number'
  );
}

function isPackedPage(value: unknown): value is PackedPage {
  return isRecord(value) && isString(value['id']) && isString(value['markdown']) && Array.isArray(value['sections']);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isArrayOf<T>(value: unknown, guard: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.every((item: unknown) => guard(item));
}
