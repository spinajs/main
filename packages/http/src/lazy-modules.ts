import { onceAsync } from '@spinajs/util';

// Loaded on first use, not at import: only a multipart form, CSV upload or XML body needs them.
export const loadFormidable = onceAsync(() => import('formidable'));
export const loadCsv = onceAsync(() => import('csv'));

type FastXmlParser = typeof import('fast-xml-parser');
const importFastXmlParser = (): Promise<FastXmlParser> => import('fast-xml-parser');

export let loadFastXmlParser = onceAsync(importFastXmlParser);

let fastXmlParser: FastXmlParser | undefined;

/** Loads fast-xml-parser for {@link loadedFastXmlParser}: an XML response function builds synchronously. */
export async function loadXmlBuilder(): Promise<void> {
  fastXmlParser ??= await loadFastXmlParser();
}

export const loadedFastXmlParser = () => fastXmlParser;

/** Test-only: forgets the loaded builder so the next XML response loads it again, optionally through `importer`. */
export function resetXmlBuilder(importer: () => Promise<FastXmlParser> = importFastXmlParser): void {
  fastXmlParser = undefined;
  loadFastXmlParser = onceAsync(importer);
}
