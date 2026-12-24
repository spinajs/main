import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { preview, type PreviewServer } from 'astro';
import { buildSite, createFixture, fixtureEnv, readDesignTree, type SiteFixture } from './fixture.ts';

// A warning can go on in indented lines, for example the files of a diagram that does not render.
const WARNING = /\d\d:\d\d:\d\d \[WARN\].*(?:\n {2}.*)*/g;

const siteDir = fileURLToPath(new URL('../../', import.meta.url));

export const DESIGN_ROOT = join(siteDir, '.cache', 'preview');
export const DESIGN_FIXTURE: SiteFixture = { root: DESIGN_ROOT, repoRoot: join(DESIGN_ROOT, 'repo'), outDir: join(DESIGN_ROOT, 'dist') };

export async function buildDesign(): Promise<void> {
  // The caches go too: they would keep pages and diagrams made before the style or plugin you are looking at changed.
  await Promise.all(['repo', 'dist', 'astro-cache', 'mermaid-cache'].map((dir) => rm(join(DESIGN_ROOT, dir), { recursive: true, force: true })));
  const fixture = await createFixture(await readDesignTree(), {}, DESIGN_ROOT);
  const started = performance.now();
  const { code, output } = await buildSite(fixture, { DOCS_MERMAID: 'svg' }, ['--config', 'test/build/design.config.ts']);
  if (code !== 0) throw new Error(output);
  for (const [warning] of stripVTControlCharacters(output).matchAll(WARNING)) console.log(warning);
  console.log(`built in ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

export async function serveDesign(): Promise<{ origin: string; server: PreviewServer }> {
  // astro.config.ts reads its folders from the environment.
  Object.assign(process.env, fixtureEnv(DESIGN_FIXTURE));
  const server = await preview({ root: siteDir, logLevel: 'warn', server: { port: 0 } });
  return { origin: `http://localhost:${server.port}`, server };
}
