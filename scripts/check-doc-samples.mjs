#!/usr/bin/env node
/**
 * Type-checks the TypeScript samples embedded in the markdown under `docs/<package>/`
 * and the guide folders (`docs/examples`, `docs/migrating`, `docs/integrations`).
 *
 * A fenced block participates only when its info string is `ts sample`, optionally
 * with a file name:
 *
 *     ```ts sample title="src/models/invoice.ts"
 *     import { Model, ModelBase } from '@spinajs/orm';
 *     ...
 *     ```
 *
 * An untitled block must stand on its own — it carries its own imports and declares
 * everything it references. Titled blocks of one page form one project: each is written
 * at its title's path, so `src/controllers/invoices.ts` can import `../models/invoice.js`.
 * Blocks fenced as plain ```ts are deliberately partial and are skipped, as is every
 * non-TypeScript fence.
 *
 * Blocks are written to .tmp/docs-samples/<run>/<folder>/ and compiled once with
 * `tsc --noEmit`. Guide folders with their own install root (integrations, whose samples
 * import third-party libraries) are written and compiled under that root instead.
 * Diagnostics are mapped back to the markdown file and line the block came from.
 *
 * Because the workspace resolves @spinajs/* through symlinks into each package's
 * built `lib/`, run `npm run build` before this.
 *
 * Usage:  node scripts/check-doc-samples.mjs [folder ...]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSamples, GUIDE_FOLDERS, samplePath } from './doc-samples/extract.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES = join(ROOT, 'packages');

const only = process.argv.slice(2);
// One folder per folder set: parallel runs for different folders must not wipe each other's samples.
const RUN = only.length ? [...only].sort().join('+') : 'all';
const OUT = join(ROOT, '.tmp', 'docs-samples', RUN);

function markdownFiles(dir) {
  const found = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...markdownFiles(full));
    else if (entry.name.endsWith('.md')) found.push(full);
  }
  return found;
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isInstalled(root) {
  if (existsSync(join(ROOT, root, 'node_modules'))) return true;
  // npm ci creates no node_modules for a manifest without dependencies.
  const manifest = JSON.parse(readFileSync(join(ROOT, root, 'package.json'), 'utf8'));
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).length === 0;
}

/** Each checked docs folder with the output directory its samples compile in. */
function folders() {
  let packages;
  try {
    packages = readdirSync(PACKAGES, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    console.error(`no packages directory at ${PACKAGES}`);
    process.exit(1);
  }

  const unknown = only.filter((name) => !packages.includes(name) && !(name in GUIDE_FOLDERS));
  if (unknown.length) {
    console.error(`no package or guide folder named ${unknown.join(', ')}`);
    process.exit(1);
  }

  const selected = [];
  for (const name of [...packages, ...Object.keys(GUIDE_FOLDERS)]) {
    if (only.length && !only.includes(name)) continue;
    const root = packages.includes(name) ? undefined : GUIDE_FOLDERS[name].root;
    if (root !== undefined && !isInstalled(root)) {
      if (only.length) {
        console.error(`run npm ci --prefix ${root} first`);
        process.exit(1);
      }
      console.log(`skipping docs/${name}: ${root} is not installed (npm ci --prefix ${root})`);
      continue;
    }
    selected.push({ name, guide: !packages.includes(name), out: root === undefined ? OUT : join(ROOT, root, '.tmp', 'samples', RUN) });
  }
  return selected;
}

function collect() {
  const samples = [];
  const problems = [];
  const esmFolders = [];
  for (const folder of folders()) {
    const docs = join(ROOT, 'docs', folder.name);
    if (!isDirectory(docs)) continue;
    if (folder.guide) esmFolders.push(join(folder.out, folder.name));

    for (const md of markdownFiles(docs)) {
      const markdown = relative(ROOT, md);
      const stem = relative(docs, md).replace(/\.md$/, '').split(sep).join('-');
      let blocks;
      try {
        blocks = extractSamples(readFileSync(md, 'utf8'));
      } catch (error) {
        problems.push(`${markdown}:${error.message}`);
        continue;
      }
      blocks.forEach((block, index) => {
        samples.push({
          out: folder.out,
          markdown,
          markdownLine: block.line,
          file: samplePath(folder.out, folder.name, stem, index, block.title),
          body: block.body,
        });
      });
    }
  }
  return { samples, problems, esmFolders };
}

// Mirrors the packages' own tsconfig, minus the rules that only make sense for
// shipped code: a documentation sample legitimately imports a symbol to show the
// import line, and legitimately declares a parameter it does not use.
function writeTsconfig(out) {
  writeFileSync(
    join(out, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2021',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          lib: ['esnext', 'dom'],
          noEmit: true,
          strictNullChecks: true,
          noImplicitAny: true,
          noUnusedLocals: false,
          noUnusedParameters: false,
          esModuleInterop: true,
          allowSyntheticDefaultImports: true,
          skipLibCheck: true,
          useDefineForClassFields: false,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          baseUrl: '.',
          typeRoots: [join(ROOT, 'node_modules', '@types')],
          types: ['node'],
        },
        include: ['**/*.ts'],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

const { samples, problems, esmFolders } = collect();

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\ndocs:check FAILED — ${problems.length} sample title problem(s)`);
  process.exit(1);
}

if (samples.length === 0) {
  console.log('no `ts sample` blocks found — nothing to check');
  process.exit(0);
}

const outs = [...new Set(samples.map((sample) => sample.out))];
for (const out of outs) rmSync(out, { recursive: true, force: true });
for (const sample of samples) {
  mkdirSync(dirname(sample.file), { recursive: true });
  writeFileSync(sample.file, `${sample.body}\n`, 'utf8');
}
// Guide folders show apps, and an app is an ES module (top-level await, `.js` imports).
for (const folder of esmFolders) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'package.json'), '{ "type": "module" }\n', 'utf8');
}

const tsc = process.platform === 'win32' ? 'tsc.cmd' : 'tsc';
let output = '';
let failed = false;
for (const out of outs) {
  writeTsconfig(out);
  const result = spawnSync(join(ROOT, 'node_modules', '.bin', tsc), ['--noEmit', '-p', join(out, 'tsconfig.json')], {
    cwd: ROOT,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) failed = true;
  output += `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

if (!failed) {
  console.log(`docs:check ok — ${samples.length} sample(s) compiled`);
  process.exit(0);
}

// tsc reports against the generated file; translate back to the markdown source so
// the reader is pointed at the block they have to fix.
const byFile = new Map(samples.map((s) => [relative(ROOT, s.file).split(sep).join('/'), s]));
const translated = output.replace(/^(\S+?\.ts)\((\d+),(\d+)\)/gm, (whole, file, line, column) => {
  const sample = byFile.get(file.split(sep).join('/'));
  if (!sample) return whole;
  return `${sample.markdown}(${sample.markdownLine + Number(line) - 1},${column}) [${file}]`;
});

console.error(translated.trim());
console.error(`\ndocs:check FAILED — ${samples.length} sample(s) checked`);
process.exit(1);
