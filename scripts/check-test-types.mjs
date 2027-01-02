/**
 * Type-checks src/ and test/ of every package. The suites run through ts-mocha, which only strips the types, and
 * tsconfig.build.json leaves test/ out, so nothing else reports a type error in a test. Runs against the built lib/.
 *
 * Usage
 * -----
 *   node scripts/check-test-types.mjs              every package
 *   node scripts/check-test-types.mjs orm http     only these
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/');
// Inside the repository, or `types: ["node", "mocha"]` does not resolve.
const CONFIG_DIR = join(ROOT, 'node_modules/.cache/test-types');

// Each generated file is checked by the client's own tests; side by side they import one that was generated with other options.
const EXCLUDE = { client: ['test/__snapshots__'] };

/** `extends` does not inherit `references`; with them tsc wants the output of each referenced tsconfig.json, which nothing builds. */
export function checkConfig(name, root = ROOT) {
  const dir = `${root}packages/${name}`;
  return {
    extends: `${dir}/tsconfig.json`,
    compilerOptions: { rootDir: root, noEmit: true, composite: false, incremental: false, declaration: false, declarationMap: false },
    ...(EXCLUDE[name] && { exclude: EXCLUDE[name].map((path) => `${dir}/${path}`) }),
  };
}

function typeCheck(name) {
  const config = join(CONFIG_DIR, `${name}.json`);
  writeFileSync(config, JSON.stringify(checkConfig(name)));
  return new Promise((resolve) => {
    let output = '';
    const tsc = spawn(process.execPath, ['node_modules/typescript-7/lib/tsc.js', '-p', config, '--pretty', 'false'], { cwd: ROOT });
    tsc.stdout.on('data', (chunk) => (output += chunk));
    tsc.stderr.on('data', (chunk) => (output += chunk));
    tsc.on('close', (code) => resolve({ name, ok: code === 0, output: output.trim() }));
  });
}

async function main() {
  const only = process.argv.slice(2);
  const all = readdirSync(join(ROOT, 'packages')).filter((name) => existsSync(join(ROOT, 'packages', name, 'tsconfig.json')));
  const unknown = only.filter((name) => !all.includes(name));
  if (unknown.length > 0) {
    console.error(`No such package: ${unknown.join(', ')}`);
    process.exit(1);
  }

  const queue = only.length > 0 ? only : all;
  const total = queue.length;
  mkdirSync(CONFIG_DIR, { recursive: true });

  let failed = 0;
  const worker = async () => {
    while (queue.length > 0) {
      const { name, ok, output } = await typeCheck(queue.shift());
      if (ok) continue;
      failed++;
      console.error(`\n✖ ${name}\n${output}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, availableParallelism()) }, worker));

  console.log(`\n${total - failed}/${total} packages type-check with their tests`);
  process.exitCode = failed > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
