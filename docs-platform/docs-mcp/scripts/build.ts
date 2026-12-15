import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { buildDocsIndexFromRepo } from '@docs-platform/model/build-index';
import { DEFAULT_SITE_ORIGIN, assertPublicOrigin, normalizeOrigin } from '@docs-platform/model/site-origin';

import { buildBundle } from '../src/bundle.ts';
import { packageIndexFiles, writePackageIndex } from '../src/package-index.ts';

const workspaceDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    repo: { type: 'string' },
    'site-origin': { type: 'string' },
    'require-public-origin': { type: 'boolean' },
    'allow-workers-dev': { type: 'boolean' },
  },
  strict: true,
});
const repoRoot = resolve(values.repo ?? join(workspaceDir, '..', '..'));
const configured = values['site-origin'] ?? process.env['DOCS_SITE_ORIGIN'];
const origin = normalizeOrigin(configured === undefined || configured.trim() === '' ? DEFAULT_SITE_ORIGIN : configured);
const siteOrigin = values['require-public-origin'] === true ? assertPublicOrigin(origin, { allowWorkersDev: values['allow-workers-dev'] === true }) : origin;

const started = performance.now();
await buildBundle(join(workspaceDir, 'dist'));
const index = await buildDocsIndexFromRepo(repoRoot, { siteOrigin });
const { files, pageCount, sectionCount } = packageIndexFiles(index);
await writePackageIndex(join(workspaceDir, 'index'), files);
process.stderr.write(`built @spinajs/docs-mcp: ${String(pageCount)} pages, ${String(sectionCount)} sections, origin ${siteOrigin}, ${String(Math.round(performance.now() - started))} ms\n`);
