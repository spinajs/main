import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const LOCAL_SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'local', 'src');

// Loads its .wasm file relative to its own module, so it must stay a real package on disk.
export const BUNDLE_EXTERNALS = ['@jitl/quickjs-wasmfile-release-sync'];

// Package mode serves a prebuilt index; builder, watcher and cache code must not ride along.
export const CHECKOUT_ONLY_INPUTS = [
  'local/src/child-builder.ts',
  'local/src/refresher.ts',
  'local/src/watch.ts',
  'local/src/content-key.ts',
  'local/src/index-cache.ts',
  'local/src/main.ts',
  'model/src/build-index.ts',
];

const slashed = (input: string): string => input.replaceAll('\\', '/');

export function forbiddenInputs(inputs: readonly string[]): string[] {
  return inputs.filter((input) => CHECKOUT_ONLY_INPUTS.some((path) => slashed(input).endsWith(path)));
}

// The repository modules package mode may bundle; a new import of any other one (git, builder, cache) fails the build.
const PACKAGE_INPUTS = [
  /(^|\/)core\/src\//,
  /(^|\/)model\/src\/site-origin\.ts$/,
  /(^|\/)local\/src\/(packaged|execute)\//,
  /(^|\/)local\/src\/(args|citations|context|features|instructions|log|packed-dir|serve|serve-http|serve-stdio)\.ts$/,
];

export function assertPackageInputs(inputs: readonly string[]): void {
  const own = inputs.filter((input) => !slashed(input).includes('node_modules/'));
  const refused = own.filter((input) => !PACKAGE_INPUTS.some((pattern) => pattern.test(slashed(input))));
  for (const input of forbiddenInputs(own)) if (!refused.includes(input)) refused.push(input);
  if (refused.length > 0) throw new Error(`the package bundle pulled in checkout-only modules: ${refused.join(', ')}`);
}

// Bundled CommonJS dependencies call require(); ESM output has none unless we create it.
const REQUIRE_SHIM = "import { createRequire as __docsCreateRequire } from 'node:module'; const require = __docsCreateRequire(import.meta.url);";

export async function buildBundle(outDir: string): Promise<{ inputs: string[] }> {
  const result = await build({
    // execute-host.ts resolves ./worker-entry.js next to itself, so both entries land in one folder.
    entryPoints: { main: resolve(LOCAL_SRC, 'packaged', 'main.ts'), 'worker-entry': resolve(LOCAL_SRC, 'execute', 'worker-entry.ts') },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outdir: outDir,
    external: BUNDLE_EXTERNALS,
    banner: { js: REQUIRE_SHIM },
    metafile: true,
    logLevel: 'warning',
  });
  const inputs = Object.keys(result.metafile.inputs);
  assertPackageInputs(inputs);
  return { inputs };
}
