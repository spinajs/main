import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Diagnostic } from '@spinajs/manifest';
import { NO_PACKAGES, isCompilerPlugin, pluginProblem, readPluginList, type DefinedCompilerPlugin, type PackageList } from '@spinajs/compiler-api';
import { closurePackageJson, dependencyClosure } from '../fragments.js';
import { compareCodeUnits } from '../sort.js';

export interface PluginLocation {
  /** The package that declares `spinajs.compiler`. */
  name: string;
  /** Absolute path of the plugin module; the package folder when there is a `problem`. */
  file: string;
  /** Why `spinajs.compiler` names no module inside the package. */
  problem?: string;
}

export interface LoadedPlugins {
  /** Matched by the list, loaded and built on this copy of the API; by package name. */
  plugins: DefinedCompilerPlugin[];
  /** `spinajs.compilerPlugins` of the analysed package; nothing when the setting is invalid. */
  trusted: PackageList;
  diagnostics: Diagnostic[];
}

interface Declaring {
  name?: string;
  spinajs?: { compiler?: unknown };
}

const error = (code: string, message: string): Diagnostic => ({ code, severity: 'error', message });
const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const read = (packageJson: string): Declaring => JSON.parse(readFileSync(packageJson, 'utf8')) as Declaring;

/** `installedAs` is the name the dependent required, never the name the package gives itself: that one is not checked by anyone. */
function declared(packageJson: string, installedAs: string): PluginLocation[] {
  const field = read(packageJson).spinajs?.compiler;
  if (!installedAs || field === undefined) return [];
  const dir = dirname(packageJson);
  if (typeof field === 'string' && field !== '') {
    const file = join(dir, field);
    const inside = relative(dir, file);
    if (inside !== '' && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)) return [{ name: installedAs, file }];
  }
  return [{ name: installedAs, file: dir, problem: `declares spinajs.compiler ${JSON.stringify(field)}, which is not a path inside the package` }];
}

// Repeated analyses of one root in one process (`analyzePackage` called again on the same package) walk its closure once.
const locatedByRoot = new Map<string, readonly Readonly<PluginLocation>[]>();

/** The plugins that the package at `root` and the packages of its dependency closure declare, by package name. */
export function locatePlugins(root: string): PluginLocation[] {
  const at = resolve(root);
  let located = locatedByRoot.get(at);
  if (located === undefined) {
    const own = join(at, 'package.json');
    const ownName = read(own).name ?? '';
    const members = dependencyClosure(at, ownName).flatMap((name) => {
      const packageJson = closurePackageJson(at, name);
      return packageJson === undefined ? [] : declared(packageJson, name);
    });
    const found = [...declared(own, ownName), ...members].sort((a, b) => compareCodeUnits(a.name, b.name));
    located = Object.freeze(found.map((location) => Object.freeze(location)));
    locatedByRoot.set(at, located);
  }
  return [...located];
}

async function load(location: PluginLocation): Promise<DefinedCompilerPlugin | Diagnostic> {
  if (!existsSync(location.file)) return error('PLG002', `compiler plugin of ${location.name} not found at ${location.file}: build the package first`);
  let loaded: { default?: unknown };
  try {
    loaded = (await import(pathToFileURL(location.file).href)) as { default?: unknown };
  } catch (err) {
    return error('PLG002', `compiler plugin of ${location.name} (${location.file}) failed to load: ${reason(err)}`);
  }
  const plugin = loaded.default;
  if (!isCompilerPlugin(plugin)) return error('PLG003', `compiler plugin of ${location.name} (${location.file}) is refused: ${pluginProblem(plugin) ?? ''}`);
  if (plugin.name !== location.name) return error('PLG004', `compiler plugin of ${location.name} (${location.file}) is refused: it names itself ${plugin.name}`);
  return plugin;
}

/** `spinajs.compilerPlugins` of the package at `root`. An invalid setting is reported as `PLG006` and trusts nothing. */
export function trustedPackages(root: string, diagnostics: Diagnostic[]): PackageList {
  try {
    return readPluginList(root);
  } catch (err) {
    diagnostics.push(error('PLG006', `${reason(err)}; until it is fixed no compiler plugin runs and no marker counts`));
    return NO_PACKAGES;
  }
}

/** Finds, filters and loads the compiler plugins for the package at `packageRoot`. A plugin that cannot run is an error diagnostic, never skipped silently. */
export async function loadCompilerPlugins(packageRoot: string): Promise<LoadedPlugins> {
  const root = resolve(packageRoot);
  const diagnostics: Diagnostic[] = [];
  const trusted = trustedPackages(root, diagnostics);
  const plugins: DefinedCompilerPlugin[] = [];
  for (const location of locatePlugins(root)) {
    if (!trusted.matches(location.name)) {
      if (location.problem === undefined) diagnostics.push({ code: 'PLG001', severity: 'info', message: `${location.name} ships a compiler plugin that was not run: add it to spinajs.compilerPlugins in package.json to run it (now: ${JSON.stringify(trusted.patterns)})` });
      continue;
    }
    if (location.problem !== undefined) {
      diagnostics.push(error('PLG002', `${location.name} ${location.problem}`));
      continue;
    }
    const loaded = await load(location);
    if ('severity' in loaded) diagnostics.push(loaded);
    else plugins.push(loaded);
  }
  return { plugins, trusted, diagnostics };
}
