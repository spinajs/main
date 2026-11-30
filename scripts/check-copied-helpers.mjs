#!/usr/bin/env node
/**
 * Fails when the byte copies of a helper that several packages carry differ, or a listed package lacks its copy.
 * Every package that carries one of the files is compared, listed or not, so a branch that merges an old copy is
 * named too. Exit codes: 0 identical, 1 a copy differs or is missing. `--root <dir>` checks another tree.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Each helper: the files a copy consists of, relative to its package folder, and the packages that carry one. */
export const COPIED_HELPERS = [
  {
    name: 'loggable-endpoint',
    files: ['src/loggable-endpoint.ts', 'test/loggable-reason.test.ts'],
    packages: ['log-otlp', 'log-source-graphana-loki', 'queue-amqp-transport', 'templates-puppeteer'],
  },
];

/** The id `git hash-object` prints for the content. */
export function blobId(content) {
  // a checkout with core.autocrlf has CRLF on disk; git hashes, and so compares, the LF form
  const normalized = Buffer.from(content.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
  return createHash('sha1').update(`blob ${normalized.length}\0`).update(normalized).digest('hex');
}

/** Per helper file: each copy's blob, the listed packages without a copy, and the copies that differ from the most common one. */
export function findCopyDrift(root, helpers = COPIED_HELPERS) {
  const packagesDir = join(root, 'packages');
  const folders = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  return helpers.flatMap((helper) =>
    helper.files.map((file) => {
      const carriers = [...new Set([...helper.packages, ...folders.filter((folder) => existsSync(join(packagesDir, folder, file)))])].sort();
      const missing = carriers.filter((folder) => !existsSync(join(packagesDir, folder, file)));
      const copies = carriers
        .filter((folder) => !missing.includes(folder))
        .map((folder) => ({ folder, blob: blobId(readFileSync(join(packagesDir, folder, file))), listed: helper.packages.includes(folder) }));
      const counts = new Map();
      for (const copy of copies) counts.set(copy.blob, (counts.get(copy.blob) ?? 0) + 1);
      const reference = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
      const differing = copies.filter((copy) => copy.blob !== reference).map((copy) => copy.folder);
      return { helper: helper.name, file, reference, copies, missing, differing };
    }),
  );
}

function main() {
  const at = process.argv.indexOf('--root');
  const root = at > 0 ? resolve(process.argv[at + 1]) : fileURLToPath(new URL('../', import.meta.url));
  let failed = false;
  for (const result of findCopyDrift(root)) {
    for (const copy of result.copies) {
      console.log(`  ${copy.blob.slice(0, 10)} packages/${copy.folder}/${result.file}${copy.listed ? '' : ' (not listed in COPIED_HELPERS)'}`);
    }
    for (const folder of result.missing) console.error(`check-copied-helpers: packages/${folder}/${result.file} is missing`);
    const same = result.copies.find((copy) => copy.blob === result.reference)?.folder;
    for (const folder of result.differing) {
      console.error(`check-copied-helpers: packages/${folder}/${result.file} differs from the other copies`);
      console.error(`  git diff --no-index packages/${same}/${result.file} packages/${folder}/${result.file}`);
    }
    const drift = result.missing.length > 0 || result.differing.length > 0;
    failed ||= drift;
    console.log(`check-copied-helpers: ${result.file} (${result.helper}): ${result.copies.length} copies, ${drift ? 'drift' : 'identical'}`);
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
