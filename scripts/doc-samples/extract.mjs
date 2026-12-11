import { join } from 'node:path';

const FENCE = /^([ \t]*)```([^\n`]*)\n([\s\S]*?)\n?\1```[ \t]*$/gm;
/** The title rule of the docs site (`docs-platform/model/src/markdown-conventions.ts`), so both read the same name. */
export const TITLE_META = /(?:^|\s)title=(?:"([^"]*)"|'([^']*)')/;

/** Docs folders that belong to no package; `root` names the install folder their samples compile in. */
export const GUIDE_FOLDERS = {
  examples: {},
  migrating: {},
  integrations: { root: 'scripts/doc-samples/integrations' },
};

function titleProblem(title) {
  if (title === '') return 'title is empty';
  if (/\s/.test(title)) return `title "${title}" must not contain whitespace`;
  const segments = title.split('/');
  if (title.includes('\\') || /^[A-Za-z]:/.test(title) || segments.some((s) => s === '' || s === '.' || s === '..')) {
    return `title "${title}" must be a relative path inside the project`;
  }
  // tsc skips node_modules and compiles only .ts here, so such a sample would never be checked.
  if (segments.includes('node_modules')) return `title "${title}" must not be inside node_modules`;
  if (!title.endsWith('.ts') || title.endsWith('.d.ts')) return `title "${title}" must name a .ts file`;
  return undefined;
}

/** `undefined` for a fence that is no sample, else its title (`undefined` when untitled). Throws the reason for bad meta. */
function readSampleMeta(info) {
  const [lang, ...rest] = info.trim().split(/\s+/);
  if (lang !== 'ts') return { sample: false };
  const meta = rest.join(' ');
  const titled = TITLE_META.exec(meta);
  const others = (titled ? meta.replace(titled[0], ' ') : meta).split(/\s+/).filter(Boolean);
  if (!others.includes('sample')) return { sample: false };
  for (const token of others) {
    if (token === 'sample') continue;
    if (token.startsWith('title=')) throw new Error(`title must be quoted: ${token}`);
    throw new Error(`unknown option "${token}" on a ts sample fence`);
  }
  if (others.filter((t) => t === 'sample').length > 1) throw new Error('"sample" is given twice');
  return { sample: true, title: titled ? (titled[1] ?? titled[2]) : undefined };
}

/**
 * Every `ts` fence whose meta holds `sample`, with the 1-based line its body starts on and its `title`, if any.
 * Throws `<fence line>: <reason>` for meta it cannot read and for a title that leaves the sample project,
 * names no `.ts` file or repeats on the page.
 */
export function extractSamples(source) {
  const blocks = [];
  const titles = new Set();
  FENCE.lastIndex = 0;
  let match;
  while ((match = FENCE.exec(source)) !== null) {
    const [, indent, info, body] = match;
    const fenceLine = source.slice(0, match.index).split('\n').length;
    let meta;
    try {
      meta = readSampleMeta(info);
    } catch (error) {
      throw new Error(`${fenceLine}: ${error.message}`);
    }
    if (!meta.sample) continue;
    const dedented = indent ? body.replace(new RegExp(`^${indent}`, 'gm'), '') : body;
    const { title } = meta;
    if (title === undefined) {
      blocks.push({ line: fenceLine + 1, body: dedented });
      continue;
    }
    const problem = titleProblem(title);
    if (problem) throw new Error(`${fenceLine}: ${problem}`);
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
