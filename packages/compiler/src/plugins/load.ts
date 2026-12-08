import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Diagnostic } from '@spinajs/manifest';
import { NO_PACKAGES, isCompilerPlugin, pluginProblem, readPluginList, type DefinedCompilerPlugin, type PackageList } from '@spinajs/compiler-api';
import { closurePackageJson, dependencyClosure } from '../fragments.js';
import { compareCodeUnits } from '../sort.js';

export interface PluginLocation {
  /** The package that declares `spinajs.compiler`. */
  name: string;
  /** Absolute path of the plugin module. */
  file: string;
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
  spinajs?: { compiler?: string };
}

const error = (code: string, message: string): Diagnostic => ({ code, severity: 'error', message });
const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const read = (packageJson: string): Declaring => JSON.parse(readFileSync(packageJson, 'utf8')) as Declaring;

function declared(packageJson: string): PluginLocation[] {
  const pkg = read(packageJson);
  return pkg.name && pkg.spinajs?.compiler ? [{ name: pkg.name, file: join(dirname(packageJson), pkg.spinajs.compiler) }] : [];
}

// The closure walk reads every installed package.json of the closure, third-party ones included (about 800 for a large package).
const locatedByRoot = new Map<string, readonly PluginLocation[]>();

/** The plugins that the package at `root` and the packages of its dependency closure declare, by package name. */
export function locatePlugins(root: string): PluginLocation[] {
  const at = resolve(root);
  let located = locatedByRoot.get(at);
  if (located === undefined) {
    const own = join(at, 'package.json');
    const members = dependencyClosure(at, read(own).name ?? '').flatMap((name) => closurePackageJson(at, name) ?? []);
    located = [own, ...members].flatMap(declared).sort((a, b) => compareCodeUnits(a.name, b.name));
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

function listOf(root: string, diagnostics: Diagnostic[]): PackageList {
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
  const trusted = listOf(root, diagnostics);
  const plugins: DefinedCompilerPlugin[] = [];
  for (const location of locatePlugins(root)) {
    if (!trusted.matches(location.name)) {
      diagnostics.push({ code: 'PLG001', severity: 'info', message: `${location.name} ships a compiler plugin that was not run: add it to spinajs.compilerPlugins in package.json to run it (now: ${JSON.stringify(trusted.patterns)})` });
      continue;
    }
    const loaded = await load(location);
    if ('severity' in loaded) diagnostics.push(loaded);
    else plugins.push(loaded);
  }
  return { plugins, trusted, diagnostics };
}
