import type { AuthzSection, ModelTenant, SourceRef, TenancyModel } from '@spinajs/manifest';
import type { Extractor, ExtractorContext } from '../context.js';
import { dependencyBases } from '../dependency-bases.js';
import { accessResources } from '../extractors/access-resources.js';
import { authzFlowOf, flowPassOf } from '../extractors/authz-flow.js';
import { authzSectionOf, sourceKey } from '../extractors/authz.js';
import { reportSharedScopedReads } from '../extractors/cache-flow.js';
import { cacheModelsOf } from '../extractors/cache-models.js';
import { personalDataOf } from '../extractors/personal-data.js';
import { checkCacheQueries } from '../extractors/cache-queries.js';
import { extractCommands } from '../extractors/commands.js';
import { extractConfigModules, extractConfigUsages } from '../extractors/config.js';
import { extractControllerBases, extractControllers } from '../extractors/controllers.js';
import { withInheritedRoutes } from '../extractors/inherited-routes.js';
import { withInheritedHandlers, withoutRetypingHints } from '../extractors/inherited-sockets.js';
import { extractClassProperties } from '../extractors/injections.js';
import { extractMigrations } from '../extractors/migrations.js';
import { extractModels } from '../extractors/models.js';
import { checkNPlusOne } from '../extractors/n-plus-one.js';
import { extractQueueMessages } from '../extractors/queue.js';
import { extractSchedules } from '../extractors/schedules.js';
import { extractServices, mergeById } from '../extractors/services.js';
import { extractSocketContracts, extractSocketControllerBases, extractSocketControllers } from '../extractors/socket.js';
import { extractSqlDialects } from '../extractors/sql-dialects.js';
import { extractSqlQueries } from '../extractors/sql.js';
import { tenancySectionOf } from '../extractors/tenancy.js';
import { tenantModelsOf } from '../extractors/tenant-models.js';
import { extractValues } from '../extractors/values.js';
import { extractWorkflows } from '../extractors/workflows.js';
import { sortBySource } from '../sort.js';
import type { Runnable } from './run.js';

/** A part of the engine's own extraction, run by the pass like a plugin until its owner ships it. */
export interface EngineStep extends Runnable<ExtractorContext> {
  /** The packages that take this step over as their compiler plugin. */
  readonly owners: readonly string[];
}

const run = <T extends { source: SourceRef }>(ctx: ExtractorContext, extractor: Extractor<T>): T[] => sortBySource(ctx.sourceFiles.flatMap((file) => extractor(ctx, file)));

interface AccessFacts {
  resources: AuthzSection['resources'];
  /** Access resource type by the source of the model's class. */
  types: Map<string, string>;
}

function accessFacts(ctx: ExtractorContext): AccessFacts {
  const written = ctx.sections.models ?? [];
  const { models, resources } = accessResources(ctx, ctx.sourceFiles, written);
  const types = new Map<string, string>();
  models.forEach((model, index) => {
    if (model !== written[index] && model.accessResource !== undefined) types.set(sourceKey(model.source), model.accessResource);
  });
  return { resources, types };
}

const tenantRows = (ctx: ExtractorContext): TenancyModel[] => tenantModelsOf(ctx, ctx.sourceFiles, ctx.sections.models ?? []);

const tenantsById = (ctx: ExtractorContext): Map<string, ModelTenant> => new Map(ctx.once(tenantRows).map((row) => [row.model, row.tenant]));

const controllers: EngineStep = {
  name: 'engine:controllers',
  owners: ['@spinajs/http', '@spinajs/http-socket'],
  writes: ['controllers', 'controllerBases', 'socketControllers', 'socketControllerBases'],
  // Readers (the flow pass) need each event's handler; the fragment does not carry it.
  publish: { socketControllers: withoutRetypingHints },
  analyze(ctx) {
    const external = dependencyBases(ctx);
    const own = run(ctx, extractControllers);
    const effective = withInheritedRoutes([...own, ...run(ctx, extractControllerBases)], ctx, external);
    const ownSockets = run(ctx, extractSocketControllers);
    const effectiveSockets = withInheritedHandlers([...ownSockets, ...run(ctx, extractSocketControllerBases)], ctx, external);
    return {
      controllers: effective.slice(0, own.length),
      controllerBases: effective.slice(own.length),
      socketControllers: effectiveSockets.slice(0, ownSockets.length),
      socketControllerBases: effectiveSockets.slice(ownSockets.length),
    };
  },
};

const classProperties: EngineStep = { name: 'engine:class-properties', owners: ['@spinajs/di'], writes: ['classProperties'], analyze: (ctx) => ({ classProperties: run(ctx, extractClassProperties) }) };
const migrations: EngineStep = { name: 'engine:migrations', owners: ['@spinajs/orm'], writes: ['migrations'], analyze: (ctx) => ({ migrations: run(ctx, extractMigrations) }) };
const schedules: EngineStep = { name: 'engine:schedules', owners: ['@spinajs/scheduler'], writes: ['schedules'], analyze: (ctx) => ({ schedules: run(ctx, extractSchedules) }) };
const commands: EngineStep = { name: 'engine:commands', owners: ['@spinajs/cli'], writes: ['commands'], analyze: (ctx) => ({ commands: run(ctx, extractCommands) }) };
const workflows: EngineStep = { name: 'engine:workflows', owners: ['@spinajs/workflow'], writes: ['workflows'], analyze: (ctx) => ({ workflows: run(ctx, extractWorkflows) }) };
const models: EngineStep = {
  name: 'engine:models',
  owners: ['@spinajs/orm'],
  writes: ['models', 'cacheModels', 'personalData'],
  analyze(ctx) {
    const models = run(ctx, extractModels);
    // `cacheModelsOf` and `personalDataOf` need the entries `extractModels` returned: a reader of `models` gets amended copies without their class declaration.
    return { models, cacheModels: sortBySource(cacheModelsOf(ctx, ctx.sourceFiles, models)), personalData: sortBySource(personalDataOf(ctx, ctx.sourceFiles, models)) };
  },
};

const tenantModels: EngineStep = {
  name: 'engine:tenant-models',
  owners: ['@spinajs/tenancy-orm'],
  writes: ['tenancy.models'],
  amend: {
    models: (entry, ctx) => {
      const tenant = ctx.once(tenantsById).get(entry.id);
      return tenant ? { ...entry, tenant } : entry;
    },
  },
  analyze: (ctx) => ({ tenancy: { models: ctx.once(tenantRows) } }),
};

const authz: EngineStep = {
  name: 'engine:authz',
  owners: ['@spinajs/authz', '@spinajs/authz-orm', '@spinajs/util'],
  writes: ['authz'],
  reads: ['controllers', 'socketControllers', 'schedules', 'commands'],
  amend: {
    models: (entry, ctx) => {
      const type = ctx.once(accessFacts).types.get(sourceKey(entry.source));
      return type === undefined ? entry : { ...entry, accessResource: type };
    },
  },
  analyze(ctx) {
    const { controllers: routes = [], socketControllers: handlers = [], schedules: tasks = [], commands: cli = [], models: written = [] } = ctx.sections;
    const { resources } = ctx.once(accessFacts);
    // The fragment's socket entries drop each event's `handler`; the authz section and the flow pass read the handler's own decorators, so both start from the unstripped entries.
    const facts = authzSectionOf(ctx, ctx.sourceFiles, { controllers: routes, socketControllers: handlers, schedules: tasks, commands: cli, resources });
    if (facts === undefined) return {};
    const inputs = { controllers: routes, socketControllers: handlers };
    const found = authzFlowOf(ctx, ctx.sourceFiles, facts, inputs, new Set(written.map((m) => m.className)), flowPassOf(ctx, ctx.sourceFiles, facts.entryPoints, inputs));
    return { authz: { resources: facts.resources, permissions: facts.permissions, entryPoints: facts.entryPoints, findings: found.findings, ignores: facts.ignores, flow: found.flow } };
  },
};

const sql: EngineStep = {
  name: 'engine:sql',
  owners: ['@spinajs/orm'],
  writes: ['sqlQueries', 'sqlDialects'],
  analyze(ctx) {
    const sqlQueries = run(ctx, extractSqlQueries);
    const sqlDialects = run(ctx, extractSqlDialects);
    for (const file of ctx.sourceFiles) checkNPlusOne(ctx, file);
    return { sqlQueries, sqlDialects };
  },
};

const cacheQueries: EngineStep = {
  name: 'engine:cache-queries',
  owners: ['@spinajs/cache-orm'],
  reads: ['models', 'cacheModels'],
  analyze: (ctx) => checkCacheQueries(ctx, ctx.sourceFiles, ctx.sections.models ?? [], ctx.sections.cacheModels ?? []),
};

const queue: EngineStep = { name: 'engine:queue', owners: ['@spinajs/queue'], writes: ['queueMessages'], analyze: (ctx) => ({ queueMessages: run(ctx, extractQueueMessages) }) };

const services: EngineStep = {
  name: 'engine:services',
  owners: ['@spinajs/di'],
  writes: ['services'],
  analyze: (ctx) => ({ services: sortBySource(mergeById(ctx.sourceFiles.flatMap((file) => extractServices(ctx, file)))) }),
};

const values: EngineStep = { name: 'engine:values', owners: ['@spinajs/di', '@spinajs/configuration', '@spinajs/http'], writes: ['values'], analyze: (ctx) => ({ values: run(ctx, extractValues) }) };
const socketContracts: EngineStep = { name: 'engine:socket-contracts', owners: ['@spinajs/http-socket'], writes: ['socketContracts'], analyze: (ctx) => ({ socketContracts: run(ctx, extractSocketContracts) }) };

const config: EngineStep = {
  name: 'engine:config',
  owners: ['@spinajs/configuration'],
  writes: ['configModules', 'configUsages'],
  analyze: (ctx) => ({ configModules: run(ctx, extractConfigModules), configUsages: run(ctx, extractConfigUsages) }),
};

const tenancy: EngineStep = {
  name: 'engine:tenancy',
  owners: ['@spinajs/tenancy', '@spinajs/tenancy-http'],
  writes: ['tenancy.entryPoints', 'tenancy.escapes', 'tenancy.ignores', 'tenancy.reaches'],
  reads: ['controllers', 'socketControllers', 'schedules', 'queueMessages', 'authz.entryPoints', 'tenancy.models'],
  analyze(ctx) {
    const { controllers: routes = [], socketControllers: handlers = [], schedules: tasks = [], queueMessages = [], authz: access, tenancy: written } = ctx.sections;
    const entryPoints = access?.entryPoints;
    // A step's `once` is its own, so the flow pass of `engine:authz` cannot be handed over: this step runs it again, only when the package declares tenancy.
    const flow = entryPoints === undefined ? undefined : () => flowPassOf(ctx, ctx.sourceFiles, entryPoints, { controllers: routes, socketControllers: handlers });
    const section = tenancySectionOf(ctx, ctx.sourceFiles, { controllers: routes, schedules: tasks, queueMessages, authz: entryPoints ? { entryPoints } : undefined, models: written?.models ?? [], flow });
    return section === undefined ? {} : { tenancy: { entryPoints: section.entryPoints, escapes: section.escapes, ignores: section.ignores, reaches: section.reaches } };
  },
};

const cacheFlow: EngineStep = {
  name: 'engine:cache-flow',
  owners: ['@spinajs/cache-http'],
  reads: ['controllers', 'authz.entryPoints'],
  analyze: (ctx) => reportSharedScopedReads(ctx, ctx.sections.controllers ?? [], ctx.sections.authz?.entryPoints ?? []),
};

/**
 * In the order `analyzePackage` ran these statements before it had a pass: the order of diagnostics with one source and
 * code, and which type keeps a schema id two types share, follow it.
 */
export const ENGINE_STEPS: readonly EngineStep[] = [controllers, classProperties, migrations, schedules, commands, workflows, models, tenantModels, authz, sql, cacheQueries, queue, services, values, socketContracts, config, tenancy, cacheFlow];
