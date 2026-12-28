import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { readFrameworkVersion } from '@docs-platform/model/framework-version';

import { stagePackage } from '../src/stage.ts';

const workspaceDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(workspaceDir, '..', '..');
const { values } = parseArgs({ options: { out: { type: 'string' }, version: { type: 'string' } }, strict: true });
const outDir = resolve(values.out ?? join(workspaceDir, '.stage'));
const version = values.version ?? (await readFrameworkVersion(repoRoot));
await stagePackage({ workspaceDir, repoRoot, outDir, version });
process.stdout.write(`${JSON.stringify({ dir: outDir, version })}\n`);
