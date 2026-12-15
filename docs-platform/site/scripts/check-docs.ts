import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDocs } from '../src/content/check-docs.ts';

const siteDir = fileURLToPath(new URL('..', import.meta.url));
const lines = await checkDocs(resolve(siteDir, '../..'));
for (const line of lines) console.log(line);
if (lines.length > 0) process.exitCode = 1;
