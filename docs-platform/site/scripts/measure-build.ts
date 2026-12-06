import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { limitBreaches, softWarnings, summarizeDist } from '../src/budget.ts';
import { readSiteSettings } from '../src/env.ts';

const siteDir = fileURLToPath(new URL('..', import.meta.url));
const astroBin = join(dirname(createRequire(import.meta.url).resolve('astro/package.json')), 'bin', 'astro.mjs');
const { values } = parseArgs({ options: { report: { type: 'string' } } });
const settings = readSiteSettings(process.env, siteDir);

const started = performance.now();
const build = spawnSync(process.execPath, [astroBin, 'build'], { cwd: siteDir, stdio: 'inherit', env: process.env });
const seconds = Math.round((performance.now() - started) / 1000);
if (build.status !== 0) {
  process.exitCode = build.status ?? 1;
} else {
  const summary = await summarizeDist(settings.outDir ?? join(siteDir, 'dist'));
  const report = { seconds, node: process.version, mermaid: settings.mermaid, ...summary, breaches: limitBreaches(summary), warnings: softWarnings(summary, seconds) };
  const text = JSON.stringify(report, null, 2);
  console.log(text);
  if (values.report !== undefined) await writeFile(values.report, text);
  if (report.breaches.length > 0) process.exitCode = 1;
}
