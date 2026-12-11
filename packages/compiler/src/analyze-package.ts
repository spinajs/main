import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type ts from 'typescript';
import { MANIFEST_VERSION, type AuthzSection, type CacheModelEntry, type Diagnostic, type ManifestFragment, type ModelEntry, type SourceRef } from '@spinajs/manifest';
import { compareCodeUnits } from './sort.js';
import { createProgramFromTsconfig } from './program.js';
import { createContext, type Extractor, type ExtractorContext } from './context.js';
import { extractClassProperties } from './extractors/injections.js';
import { extractServices, mergeById } from './extractors/services.js';
import { extractValues } from './extractors/values.js';
import { extractConfigModules, extractConfigUsages } from './extractors/config.js';
import { extractControllerBases, extractControllers } from './extractors/controllers.js';
import { withInheritedRoutes } from './extractors/inherited-routes.js';
import { withInheritedHandlers, withoutRetypingHints } from './extractors/inherited-sockets.js';
import { dependencyBases } from './dependency-bases.js';
import { extractSocketContracts, extractSocketControllerBases, extractSocketControllers } from './extractors/socket.js';
import { extractModels } from './extractors/models.js';
import { extractMigrations } from './extractors/migrations.js';
import { extractSchedules } from './extractors/schedules.js';
import { extractCommands } from './extractors/commands.js';
import { extractQueueMessages } from './extractors/queue.js';
import { accessResources } from './extractors/access-resources.js';
import { authzSectionOf, type AuthzInputs } from './extractors/authz.js';
import { authzFlowOf, flowPassOf, type FlowPass } from './extractors/authz-flow.js';
import { tenantModelsOf, withTenants } from './extractors/tenant-models.js';
import { tenancyOf } from './extractors/tenancy.js';
import { cacheModelsOf } from './extractors/cache-models.js';
import { extractWorkflows } from './extractors/workflows.js';
import { extractSqlQueries } from './extractors/sql.js';
import { extractSqlDialects } from './extractors/sql-dialects.js';
import { checkNPlusOne } from './extractors/n-plus-one.js';
import { declaredDirsOf, isUnderDeclaredDirs, type DirSection } from './extractors/declared-dirs.js';
import { discoveredBy, type AppDirs, type ScannedEntry } from './extractors/effective-dirs.js';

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
   * For an app: with `effectiveDirs`, mark a controller, socket controller, schedule, command, migration or workflow
   * `mountedBy` unless a scan of those dirs brings it in. The dirs map back to the sources through the tsconfig `outDir`
   * and `rootDir`. Without them nothing is marked.
   */
}

const compareSource = (a: SourceRef, b: SourceRef): number => compareCodeUnits(a.file, b.file) || a.line - b.line || a.col - b.col;

function sortBySource<T extends { source: SourceRef }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => compareSource(a.source, b.source));
}

function cacheSection(entries: CacheModelEntry[]): Pick<ManifestFragment, 'cacheModels'> {
  return entries.length ? { cacheModels: sortBySource(entries) } : {};
}

function sortDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) => {
    if (!a.source || !b.source) return a.source ? 1 : b.source ? -1 : compareCodeUnits(a.code, b.code);
    return compareSource(a.source, b.source) || compareCodeUnits(a.code, b.code);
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
  return out.sort(compareCodeUnits);
}

/** The extractors' authz facts with the findings and coverage of the flow pass, and the pass, which the tenancy section reads too. */
function authzOf(ctx: ExtractorContext, files: readonly ts.SourceFile[], inputs: AuthzInputs, handlers: Pick<AuthzInputs, 'controllers' | 'socketControllers'>, models: readonly ModelEntry[]): { authz?: AuthzSection; flow?: FlowPass } {
  const facts = authzSectionOf(ctx, files, inputs);
  if (facts === undefined) return {};
  const flow = flowPassOf(ctx, files, facts.entryPoints, handlers);
  const found = authzFlowOf(ctx, files, facts, handlers, new Set(models.map((m) => m.className)), flow);
  // Key order as the fragments on disk have it: findings before ignores.
  return { authz: { resources: facts.resources, permissions: facts.permissions, entryPoints: facts.entryPoints, findings: found.findings, ignores: facts.ignores, flow: found.flow }, flow };
}

export function analyzePackage(options: AnalyzeOptions): Promise<ManifestFragment> {
  const root = resolve(options.packageRoot);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; version: string; main?: string };
  const loaded = createProgramFromTsconfig(options.tsconfig);
  const ctx = createContext(loaded, pkg.name, root, { schemaDerivation: options.schemaDerivation });
  const files = [...loaded.sourceFiles].sort((a, b) => compareCodeUnits(a.fileName, b.fileName));

  const run = <T extends { source: SourceRef }>(extractor: Extractor<T>): T[] => sortBySource(files.flatMap((f) => extractor(ctx, f)));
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
  const isListed = (section: DirSection, entry: { source: SourceRef }): boolean => !declared || isUnderDeclaredDirs(entry.source.file, section, declared);
  const scanned = <T extends ScannedEntry>(section: DirSection, extractor: Extractor<T>): T[] => run(extractor).filter((e) => isListed(section, e));
  // A package's class outside its declared dirs is only a base; an app's class outside its dirs is flagged by `marked`.
  const external = dependencyBases(ctx);
  const ownControllers = run(extractControllers);
  const effective = withInheritedRoutes([...ownControllers, ...run(extractControllerBases)], ctx, external);
  const allControllers = effective.slice(0, ownControllers.length);
  const controllerBases = sortBySource([...effective.slice(ownControllers.length), ...allControllers.filter((c) => !isListed('controllers', c))]);
  const ownSockets = run(extractSocketControllers);
  const effectiveSockets = withInheritedHandlers([...ownSockets, ...run(extractSocketControllerBases)], ctx, external);
  const allSocketControllers = effectiveSockets.slice(0, ownSockets.length).map(withoutRetypingHints);
  const socketControllerBases = sortBySource([...effectiveSockets.slice(ownSockets.length), ...allSocketControllers.filter((c) => !isListed('socketControllers', c))]);
  const classProperties = run(extractClassProperties);
  const controllers = allControllers.filter((c) => isListed('controllers', c));
  const socketControllers = allSocketControllers.filter((c) => isListed('socketControllers', c));
  const migrations = scanned('migrations', extractMigrations);
  const schedules = scanned('schedules', extractSchedules);
  const commands = scanned('commands', extractCommands);
  const workflows = scanned('workflows', extractWorkflows);
  discovered?.requireDirs(controllers.length + socketControllers.length + migrations.length + schedules.length + commands.length + workflows.length);
  const marked = <T extends ScannedEntry>(section: DirSection, entries: T[]): T[] => (discovered ? discovered.filter(section, entries) : entries);
  const extracted = run(extractModels);
  const tenantModels = tenantModelsOf(ctx, files, extracted);
  const { models: typedModels, resources } = accessResources(ctx, files, extracted);
  const models = withTenants(typedModels, tenantModels);
  const cacheModels = cacheSection(cacheModelsOf(ctx, files, extracted));
  // The written socket entries drop each event's `handler` (`withoutRetypingHints`); the authz section and the flow pass
  // read the handler's own decorators, so both start from the unstripped entries.
  const socketHandlers = effectiveSockets.slice(0, ownSockets.length).filter((c) => isListed('socketControllers', c));
  const { authz, flow } = authzOf(ctx, files, { controllers, socketControllers: socketHandlers, schedules, commands, resources }, { controllers, socketControllers: socketHandlers }, models);

  const sqlQueries = run(extractSqlQueries);
  const sqlDialects = run(extractSqlDialects);
  for (const file of files) checkNPlusOne(ctx, file);
  const queueMessages = run(extractQueueMessages);
  const fragment: ManifestFragment = {
    manifestVersion: MANIFEST_VERSION,
    package: {
      name: pkg.name,
      version: pkg.version,
      entry: (pkg.main ?? 'lib/index.js').replace(/^\.\//, ''),
      outDir,
      configFiles: configFilesOf(root),
    },
    services: sortBySource(mergeById(files.flatMap((f) => extractServices(ctx, f)))),
    values: run(extractValues),
    controllers: marked('controllers', controllers),
    ...(controllerBases.length ? { controllerBases } : {}),
    ...(classProperties.length ? { classProperties } : {}),
    socketControllers: marked('socketControllers', socketControllers),
    ...(socketControllerBases.length ? { socketControllerBases } : {}),
    socketContracts: run(extractSocketContracts),
    configModules: run(extractConfigModules),
    configUsages: run(extractConfigUsages),
    models,
    migrations: marked('migrations', migrations),
    schedules: marked('schedules', schedules),
    commands: marked('commands', commands),
    ...(discovered?.scanFiles.length ? { scanFiles: discovered.scanFiles } : {}),
    queueMessages,
    ...(workflows.length ? { workflows: marked('workflows', workflows) } : {}),
    ...(sqlQueries.length ? { sqlQueries } : {}),
    ...(sqlDialects.length ? { sqlDialects } : {}),
    ...cacheModels,
    ...(authz ? { authz } : {}),
    ...tenancyOf(ctx, files, { controllers, schedules, queueMessages, authz, models: tenantModels, flow }),
    schemas: Object.fromEntries([...Object.entries(ctx.schemas), ...ctx.schemaRegistry].sort(([a], [b]) => compareCodeUnits(a, b))),
    diagnostics: sortDiagnostics(ctx.diagnostics),
  };
  return Promise.resolve(fragment);
}
