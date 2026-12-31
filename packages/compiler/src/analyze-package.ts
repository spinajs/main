import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { DefinedCompilerPlugin } from '@spinajs/compiler-api';
import { MANIFEST_VERSION, type Diagnostic, type ManifestFragment } from '@spinajs/manifest';
import { compareStrings, uniqueBy } from '@spinajs/util';
import { compareSource } from './sort.js';
import { createProgramFromTsconfig } from './program.js';
import { createContext, pluginContext, type ExtractorContext } from './context.js';
import { declaredDirsOf, isUnderDeclaredDirs, type DirSection } from './extractors/declared-dirs.js';
import { discoveredBy, type AppDirs, type ScannedEntry } from './extractors/effective-dirs.js';
import { ENGINE_STEPS } from './plugins/builtin.js';
import { loadCompilerPlugins, trustedPackages, type LoadedPlugins } from './plugins/load.js';
import { orderPlugins } from './plugins/order.js';
import { PluginRun, guardedSchemaHooks, type Runnable } from './plugins/run.js';

export interface AnalyzeOptions extends Partial<AppDirs> {
  tsconfig: string;
  packageRoot: string;
  /** Derive JSON Schemas from TypeScript types (default true). */
  schemaDerivation?: boolean;
  /**
   * For a package that others depend on: list a controller, socket controller, schedule, command, migration or workflow
   * only when its file is under a dir the package's own config declares for that section. Directory discovery finds exactly
   * those; the rest is registered by importing the package, or not at all (an opt-in subpath, an abstract base).
   */
  declaredDirsOnly?: boolean;
  /**
   * Run exactly these compiler plugins after the engine's own steps, instead of the ones found in the dependency closure.
   * For a package's tests of its own plugin.
   */
  plugins?: readonly DefinedCompilerPlugin[];
}

function sortDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) => {
    if (!a.source || !b.source) return a.source ? 1 : b.source ? -1 : compareStrings(a.code, b.code);
    return compareSource(a.source, b.source) || compareStrings(a.code, b.code);
  });
}

function outDirOf(rootDir: string, outDir: string | undefined): string {
  return outDir ? relative(rootDir, outDir).split(sep).join('/') || '.' : 'lib';
}

const BUILT_EXTENSIONS: Readonly<Record<string, string>> = { '.ts': '.js', '.mts': '.mjs', '.cts': '.cjs', '.js': '.js', '.mjs': '.mjs', '.cjs': '.cjs', '.json': '.json' };

/**
 * Built names of the files under `src/config`, relative to the outDir: what the runtime globs from
 * `<package>/<outDir>/config` when it runs without a manifest.
 */
export function configFilesOf(packageRoot: string): string[] {
  const dir = join(packageRoot, 'src', 'config');
  if (!existsSync(dir)) return [];

  const out: string[] = [];
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || /\.d\.[mc]?ts$/.test(entry.name)) continue;
    const ext = /\.[^.]+$/.exec(entry.name)?.[0] ?? '';
    const built = BUILT_EXTENSIONS[ext];
    if (!built) continue;
    const rel = relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/');
    out.push(`config/${rel.slice(0, rel.length - ext.length)}${built}`);
  }
  return out.sort(compareStrings);
}

function pluginsFor(options: AnalyzeOptions, root: string): Promise<LoadedPlugins> {
  if (!options.plugins) return loadCompilerPlugins(root);
  const diagnostics: Diagnostic[] = [];
  return Promise.resolve({ plugins: [...options.plugins], trusted: trustedPackages(root, diagnostics), diagnostics });
}

/** The list sections a fragment carries only when they have entries, in fragment order. */
function optionalLists(result: PluginRun<ExtractorContext>): Pick<ManifestFragment, 'sqlQueries' | 'sqlDialects' | 'cacheModels' | 'personalData' | 'aiTools'> {
  const sqlQueries = result.list('sqlQueries');
  const sqlDialects = result.list('sqlDialects');
  const cacheModels = result.list('cacheModels');
  const personalData = result.list('personalData');
  const aiTools = result.list('aiTools');
  return {
    ...(sqlQueries.length ? { sqlQueries } : {}),
    ...(sqlDialects.length ? { sqlDialects } : {}),
    ...(cacheModels.length ? { cacheModels } : {}),
    ...(personalData.length ? { personalData } : {}),
    ...(aiTools.length ? { aiTools } : {}),
  };
}

export async function analyzePackage(options: AnalyzeOptions): Promise<ManifestFragment> {
  const root = resolve(options.packageRoot);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; version: string; main?: string };
  const loaded = createProgramFromTsconfig(options.tsconfig);
  const found = await pluginsFor(options, root);
  const ordered = orderPlugins<Runnable<ExtractorContext>>([...ENGINE_STEPS, ...found.plugins]);
  // Reported after the pass: a hook runs while a step derives a schema, and the context does not exist yet here.
  const hookProblems: Diagnostic[] = [];
  const schemaHooks = ordered.order.flatMap((plugin) => guardedSchemaHooks(plugin, (diagnostic) => hookProblems.push(diagnostic)) ?? []);
  const ctx = createContext(loaded, pkg.name, root, { schemaDerivation: options.schemaDerivation, trusted: found.trusted, schemaHooks });
  ctx.diagnostics.push(...found.diagnostics, ...ordered.diagnostics);
  const files = ctx.sourceFiles;

  const outDir = outDirOf(root, loaded.program.getCompilerOptions().outDir);
  const declared = options.declaredDirsOnly ? declaredDirsOf(files, root) : undefined;
  const { effectiveDirs, defaultDirs, requireAppDirs, runAppRoot } = options;
  const discovered = effectiveDirs
    ? discoveredBy(
        { effectiveDirs, defaultDirs, requireAppDirs, runAppRoot },
        { root, rootDir: loaded.emitRoot, outDir: resolve(root, outDir) },
        { checker: loaded.checker, options: loaded.program.getCompilerOptions(), files, packageName: pkg.name },
        (diagnostic) => ctx.diagnostics.push(diagnostic),
      )
    : undefined;

  const result = new PluginRun(ordered.order, {
    contextFor: (_plugin, sections) => pluginContext(ctx, sections),
    // A package's class outside its declared dirs is only a base; an app's class outside its dirs is flagged by `marked`.
    listed: (section, entry) => !declared || isUnderDeclaredDirs(entry.source.file, section, declared),
    report: (diagnostic) => ctx.diagnostics.push(diagnostic),
  }).run();

  const controllers = result.list('controllers');
  const socketControllers = result.list('socketControllers');
  const migrations = result.list('migrations');
  const schedules = result.list('schedules');
  const commands = result.list('commands');
  const workflows = result.list('workflows');
  discovered?.requireDirs(controllers.length + socketControllers.length + migrations.length + schedules.length + commands.length + workflows.length);
  const marked = <T extends ScannedEntry>(section: DirSection, entries: T[]): T[] => (discovered ? discovered.filter(section, entries) : entries);
  const controllerBases = result.controllerBases();
  const socketControllerBases = result.socketControllerBases();
  const classProperties = result.list('classProperties');
  const authz = result.keyed('authz');
  const tenancy = result.keyed('tenancy');

  return {
    manifestVersion: MANIFEST_VERSION,
    package: {
      name: pkg.name,
      version: pkg.version,
      entry: (pkg.main ?? 'lib/index.js').replace(/^\.\//, ''),
      outDir,
      configFiles: configFilesOf(root),
    },
    services: result.list('services'),
    values: result.list('values'),
    controllers: marked('controllers', controllers),
    ...(controllerBases.length ? { controllerBases } : {}),
    ...(classProperties.length ? { classProperties } : {}),
    socketControllers: marked('socketControllers', socketControllers),
    ...(socketControllerBases.length ? { socketControllerBases } : {}),
    socketContracts: result.list('socketContracts'),
    // A package registers its schema at import and again in its Bootstrapper.
    configModules: uniqueBy(result.list('configModules'), (m) => m.schemaId),
    configUsages: result.list('configUsages'),
    models: result.list('models'),
    migrations: marked('migrations', migrations),
    schedules: marked('schedules', schedules),
    commands: marked('commands', commands),
    ...(discovered?.scanFiles.length ? { scanFiles: discovered.scanFiles } : {}),
    queueMessages: result.list('queueMessages'),
    ...(workflows.length ? { workflows: marked('workflows', workflows) } : {}),
    ...optionalLists(result),
    ...(authz ? { authz } : {}),
    ...(tenancy ? { tenancy } : {}),
    schemas: Object.fromEntries([...Object.entries(ctx.schemas), ...ctx.schemaRegistry].sort(([a], [b]) => compareStrings(a, b))),
    diagnostics: sortDiagnostics([...ctx.diagnostics, ...hookProblems]),
  };
}
