import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildDocsIndexFromRepo } from './build-index.ts';

export const DEFAULT_SITE_ORIGIN = 'https://docs.example.com';

export interface CliIo {
  env: Record<string, string | undefined>;
  log(line: string): void;
}

const USAGE = 'usage: build-index.mjs --repo <root> --out <file> [--site-origin <url>]';

export async function runBuildIndexCli(argv: string[], io: CliIo): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { repo: { type: 'string' }, out: { type: 'string' }, 'site-origin': { type: 'string' } },
    strict: true,
  });
  if (values.repo === undefined || values.out === undefined) {
    io.log(USAGE);
    return 2;
  }

  const siteOrigin = values['site-origin'] ?? io.env['DOCS_SITE_ORIGIN'] ?? DEFAULT_SITE_ORIGIN;
  const started = performance.now();
  const index = await buildDocsIndexFromRepo(resolve(values.repo), { siteOrigin });
  const json = JSON.stringify(index);
  const out = resolve(values.out);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, json);

  const sections = index.pages.reduce((count, page) => count + page.sections.length, 0);
  const mib = (json.length / 1048576).toFixed(1);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  io.log(`docs-index: ${index.pages.length} pages, ${sections} sections, ${mib} MiB, commit ${index.commit.slice(0, 12)}, ${seconds} s -> ${out}`);
  return 0;
}
