#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { packageMain } = await import('../dist/main.js');
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
process.exitCode = await packageMain(process.argv.slice(2), process.env, {
  indexDir: fileURLToPath(new URL('../index/', import.meta.url)),
  packageRoot: fileURLToPath(new URL('..', import.meta.url)),
  packageVersion: manifest.version,
});
