import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { runPackSmoke } from '../src/smoke.ts';

const workspaceDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { keep: { type: 'boolean' } }, strict: true });
const problems = await runPackSmoke({ workspaceDir, repoRoot: resolve(workspaceDir, '..', '..'), keep: values.keep === true });
for (const problem of problems) process.stderr.write(`FAIL ${problem}\n`);
process.exitCode = problems.length === 0 ? 0 : 1;
