import { join } from 'node:path';

const FENCE = /^([ \t]*)```([^\n`]*)\n([\s\S]*?)\n?\1```[ \t]*$/gm;
export const SAMPLE_INFO = /^ts\s+sample(?:\s+title=(?:"([^"]+)"|'([^']+)'))?\s*$/;

/** Docs folders that belong to no package; `root` names the install folder their samples compile in. */
export const GUIDE_FOLDERS = {
  examples: {},
  migrating: {},
  integrations: { root: 'scripts/doc-samples/integrations' },
};

function isSafeTitle(title) {
  if (title.includes('\\') || title.startsWith('/') || /^[A-Za-z]:/.test(title)) return false;
  return title.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * Every `ts sample` block of a page with the 1-based line its body starts on and its `title`, if any.
 * Throws `<fence line>: <reason>` for a title that leaves the sample project or repeats on the page.
 */
export function extractSamples(source) {
  const blocks = [];
  const titles = new Set();
  FENCE.lastIndex = 0;
  let match;
  while ((match = FENCE.exec(source)) !== null) {
    const [, indent, info, body] = match;
    const sample = SAMPLE_INFO.exec(info.trim());
    if (!sample) continue;
    const fenceLine = source.slice(0, match.index).split('\n').length;
    const dedented = indent ? body.replace(new RegExp(`^${indent}`, 'gm'), '') : body;
    const title = sample[1] ?? sample[2];
    if (title === undefined) {
      blocks.push({ line: fenceLine + 1, body: dedented });
      continue;
    }
    if (!isSafeTitle(title)) throw new Error(`${fenceLine}: title "${title}" must be a relative path inside the project`);
    if (titles.has(title)) throw new Error(`${fenceLine}: title "${title}" repeats on this page`);
    titles.add(title);
    blocks.push({ line: fenceLine + 1, body: dedented, title });
  }
  return blocks;
}

/** Titled samples of one page share a folder so they can import each other; untitled ones stay one file each. */
export function samplePath(outDir, folder, stem, index, title) {
  return title === undefined ? join(outDir, folder, `${stem}-${index + 1}.ts`) : join(outDir, folder, stem, title);
}
