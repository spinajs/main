import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseMarkdown } from '@docs-platform/model/content-rules';
import { z } from 'astro/zod';
import { visit } from 'unist-util-visit';
import type { SiteSettings } from '../env.ts';

export const MERMAID_THEMES = { light: 'default', dark: 'dark' } as const;

export type MermaidTheme = keyof typeof MERMAID_THEMES;

export interface RenderedSvg {
  id: string;
  svg: string;
}

export type RenderBatch = (diagrams: readonly string[], theme: MermaidTheme) => Promise<(RenderedSvg | Error)[]>;

export interface MermaidCache {
  dir: string;
  rendererVersion: string;
}

export interface DiagramSvgs {
  light: string;
  dark: string;
}

const svgsSchema = z.object({ light: z.string(), dark: z.string() });
const versionSchema = z.object({ version: z.string() });

export function diagramKey(code: string, cache: MermaidCache): string {
  return createHash('sha256').update(cache.rendererVersion).update('\0').update(code).digest('hex').slice(0, 32);
}

export async function readDiagram(code: string, cache: MermaidCache): Promise<DiagramSvgs | undefined> {
  const text = await readOptional(cacheFile(code, cache));
  if (text === undefined) return undefined;
  const parsed = svgsSchema.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : undefined;
}

export async function prerenderDiagrams(codes: Iterable<string>, cache: MermaidCache, render: RenderBatch): Promise<string[]> {
  const missing: string[] = [];
  for (const code of new Set(codes)) {
    if ((await readDiagram(code, cache)) === undefined) missing.push(code);
  }
  if (missing.length === 0) return [];
  const [light, dark] = await Promise.all([render(missing, 'light'), render(missing, 'dark')]);
  await mkdir(cache.dir, { recursive: true });
  const failures: string[] = [];
  for (const [index, code] of missing.entries()) {
    const lightSvg = light[index];
    const darkSvg = dark[index];
    if (lightSvg === undefined || lightSvg instanceof Error || darkSvg === undefined || darkSvg instanceof Error) {
      const error = lightSvg instanceof Error ? lightSvg : darkSvg instanceof Error ? darkSvg : new Error('no result');
      failures.push(`${firstLine(code)}: ${error.message}`);
      continue;
    }
    // Both copies sit in one page; mermaid's per-batch ids would collide across pages' batches and themes.
    const prefix = `mmd-${diagramKey(code, cache).slice(0, 12)}`;
    const svgs: DiagramSvgs = { light: renameSvgId(lightSvg.svg, lightSvg.id, `${prefix}-light`), dark: renameSvgId(darkSvg.svg, darkSvg.id, `${prefix}-dark`) };
    await writeFile(cacheFile(code, cache), JSON.stringify(svgs));
  }
  return failures;
}

export function renameSvgId(svg: string, from: string, to: string): string {
  return svg.replace(new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`, 'g'), to);
}

export function diagramHtml(svgs: DiagramSvgs): string {
  return `<figure class="mermaid-diagram" data-pagefind-ignore="all"><div class="mermaid-light">${svgs.light}</div><div class="mermaid-dark">${svgs.dark}</div></figure>`;
}

export function mermaidBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  visit(parseMarkdown(markdown), 'code', (node) => {
    if (node.lang === 'mermaid') blocks.push(node.value);
  });
  return blocks;
}

/** Diagrams Mermaid cannot parse stay readable as code instead of failing the whole site build. */
export function mermaidAsCode(markdown: string, codes: ReadonlySet<string>): string {
  const starts: number[] = [];
  visit(parseMarkdown(markdown), 'code', (node) => {
    const start = node.position?.start.offset;
    if (node.lang === 'mermaid' && codes.has(node.value) && start !== undefined) starts.push(start);
  });
  let out = markdown;
  for (const start of starts.reverse()) {
    const at = out.indexOf('mermaid', start);
    out = `${out.slice(0, at)}text${out.slice(at + 'mermaid'.length)}`;
  }
  return out;
}

export async function rendererVersion(siteDir: string): Promise<string> {
  const [isomorphic, mermaid] = await Promise.all([
    installedVersion(siteDir, ['mermaid-isomorphic']),
    installedVersion(siteDir, ['mermaid-isomorphic/node_modules/mermaid', 'mermaid']),
  ]);
  return `mermaid-isomorphic@${isomorphic}+mermaid@${mermaid}`;
}

export async function mermaidCacheFor(settings: SiteSettings, siteDir: string): Promise<MermaidCache> {
  return { dir: settings.mermaidCacheDir, rendererVersion: await rendererVersion(siteDir) };
}

/** npm workspaces hoist to docs-platform/node_modules, so look in every node_modules above the site. */
async function installedVersion(fromDir: string, names: readonly string[]): Promise<string> {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    for (const name of names) {
      const text = await readOptional(join(dir, 'node_modules', name, 'package.json'));
      if (text !== undefined) return versionSchema.parse(JSON.parse(text)).version;
    }
    if (dirname(dir) === dir) throw new Error(`${names.join(' or ')} is not installed above ${fromDir}`);
  }
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function cacheFile(code: string, cache: MermaidCache): string {
  return join(cache.dir, `${diagramKey(code, cache)}.json`);
}

function firstLine(code: string): string {
  return code.split('\n', 1)[0] ?? '';
}
