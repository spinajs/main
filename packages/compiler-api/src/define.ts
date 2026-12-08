import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CompilerApiStamp, CompilerPlugin, DefinedCompilerPlugin } from './contract.js';
import { ts } from './ts.js';

// `src/` under ts-node and `lib/` once built both sit one level below the package root.
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/** This copy of the API. A plugin was built on it when its `api` is this very object. */
export const API_STAMP: CompilerApiStamp = Object.freeze({ version: VERSION, file: fileURLToPath(import.meta.url), typescript: ts.version });

export function defineCompilerPlugin(plugin: CompilerPlugin): DefinedCompilerPlugin {
  return { ...plugin, api: API_STAMP };
}

function isStamp(value: unknown): value is CompilerApiStamp {
  if (typeof value !== 'object' || value === null || !('version' in value) || !('file' in value) || !('typescript' in value)) return false;
  return typeof value.version === 'string' && typeof value.file === 'string' && typeof value.typescript === 'string';
}

const describeStamp = (stamp: CompilerApiStamp): string => `@spinajs/compiler-api ${stamp.version} at ${stamp.file} (typescript ${stamp.typescript})`;

/** Why `value` cannot run in this compile; `undefined` when it is a plugin built on this copy of the API. */
export function pluginProblem(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('api' in value) || !('name' in value) || typeof value.name !== 'string') {
    return 'its default export is not the result of defineCompilerPlugin()';
  }
  if (value.api === API_STAMP) return undefined;
  const other = isStamp(value.api) ? describeStamp(value.api) : 'an unknown copy of @spinajs/compiler-api';
  return `it was built on ${other}; this compile runs ${describeStamp(API_STAMP)}`;
}

export function isCompilerPlugin(value: unknown): value is DefinedCompilerPlugin {
  return pluginProblem(value) === undefined;
}
