import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PackageList } from './contract.js';

export const DEFAULT_COMPILER_PLUGINS: readonly string[] = ['@spinajs/*'];

const SCOPE_GLOB = /^@[a-z0-9][a-z0-9._-]*\/\*$/;
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

export function packageList(patterns: readonly string[]): PackageList {
  for (const pattern of patterns) {
    if (!SCOPE_GLOB.test(pattern) && !PACKAGE_NAME.test(pattern)) throw new Error(`spinajs.compilerPlugins: '${pattern}' is neither a package name nor a scope glob such as '@acme/*'`);
  }
  const names = new Set(patterns.filter((pattern) => !pattern.endsWith('/*')));
  const scopes = patterns.filter((pattern) => pattern.endsWith('/*')).map((pattern) => pattern.slice(0, -1));
  // A dependency key comes from a package.json as untrusted as its code: `@acme/../evil` starts with the scope and reaches another folder.
  return { patterns: [...patterns], matches: (packageName) => PACKAGE_NAME.test(packageName) && (names.has(packageName) || scopes.some((scope) => packageName.startsWith(scope))) };
}

export const NO_PACKAGES: PackageList = packageList([]);

/**
 * The packages whose compiler plugins run and whose markers count for the package at `packageRoot`:
 * `package.json#spinajs.compilerPlugins`, or `@spinajs/*` when unset. The package itself counts only when the list matches it.
 */
export function readPluginList(packageRoot: string): PackageList {
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { spinajs?: { compilerPlugins?: unknown } };
  const setting = pkg.spinajs?.compilerPlugins;
  if (setting === undefined) return packageList(DEFAULT_COMPILER_PLUGINS);
  if (!Array.isArray(setting) || !setting.every((pattern): pattern is string => typeof pattern === 'string')) {
    throw new Error('spinajs.compilerPlugins must be a list of package names and scope globs');
  }
  return packageList(setting);
}
