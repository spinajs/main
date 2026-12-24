import { fileURLToPath } from 'node:url';
import { checkDocs } from '../src/content/check-docs.ts';
import { readSiteSettings } from '../src/env.ts';

const siteDir = fileURLToPath(new URL('..', import.meta.url));
const lines = await checkDocs(readSiteSettings(process.env, siteDir).repoRoot);
for (const line of lines) console.log(line);
if (lines.length > 0) process.exitCode = 1;
