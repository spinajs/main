import { AsyncService, DI, getTypeName, Injectable, ResolveType, Singleton } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { Log, Logger } from '@spinajs/log-common';
import { ListFromFiles, SCAN_GLOB } from '@spinajs/reflection';
import { DataValidator } from '@spinajs/validation';
import { ScheduleNotFound, ScheduleTenantRequired } from '../contract.js';
import { ScheduleValidationError } from '../errors.js';
import { getBuiltinDeclarations, getScheduleDeclarations } from '../decorators.js';
import type { ScheduleDefinition, SchedulerConfig } from '../interfaces.js';
import { buildDefinitions } from './definitions.js';
import { NoScheduleTenancy, ScheduleTenancy } from '../tenancy.js';
import { blackHoleConnections, type QueueRoutingConfig } from '../emit/routing.js';
// the built-in retention schedule, also in processes that never load the index (CLI)
import '../retention/SchedulerRetentionTask.js';

@Singleton()
@Injectable()
export class ScheduleRegistry extends AsyncService {
  @Logger('SCHEDULER')
  protected Log: Log;

  @Config('scheduler')
  protected Config: SchedulerConfig;

  @Config('queue.default')
  protected QueueDefault: QueueRoutingConfig['default'];

  @Config('queue.routing')
  protected QueueRouting: QueueRoutingConfig['routing'];

  @Config('queue.connections')
  protected QueueConnections: QueueRoutingConfig['connections'];

  // Listing the files imports them, which runs their @Schedule decorators.
  @ListFromFiles(SCAN_GLOB, 'system.dirs.schedules')
  protected ScheduleFiles: Promise<unknown[]>;

  public config: SchedulerConfig;

  protected definitions = new Map<string, ScheduleDefinition>();

  protected validateParamsSchema: (schema: object) => string | null = () => null;

  public async resolve(): Promise<void> {
    await this.ScheduleFiles;
    this.config = this.Config;
    const validator = await DI.resolve(DataValidator);

    this.validateParamsSchema = (schema) => {
      const [ok, errors] = validator.validateSchema(schema);
      return ok ? null : (errors ?? []).map((e) => e.message ?? e.keyword).join('; ');
    };

    const defs = buildDefinitions({
      declarations: [...getScheduleDeclarations(), ...getBuiltinDeclarations(this.config)],
      config: this.config.schedules,
      tickMs: this.config.tick,
      validateParamsSchema: this.validateParamsSchema,
    });

    const problems = this.sharedTaskProblems(defs);
    if (problems.length) throw new ScheduleValidationError(problems);

    this.definitions = new Map(defs.map((d) => [d.name, d]));
    const tenancy = await Promise.resolve(DI.resolve(ScheduleTenancy));
    for (const d of defs) {
      if (d.tenancy === 'each' && tenancy instanceof NoScheduleTenancy) {
        this.Log.error(
          `schedule ${d.name}: tenancy 'each' runs once per active tenant and no tenant source is installed (import '@spinajs/tenancy/scheduler'); it has no instance and never runs`,
        );
      }
      if (d.runOn === 'all' && d.retry) {
        this.Log.warn(
          `schedule ${d.name}: retry is ignored for runOn 'all'; a failed local run waits for the next occurrence`,
        );
      }
      if (d.emit && d.retry) {
        this.Log.warn(`schedule ${d.name}: retry is ignored in emit mode; the queue retries the job`);
      }
      if (d.emit) {
        const queue = { default: this.QueueDefault, routing: this.QueueRouting, connections: this.QueueConnections };
        for (const c of blackHoleConnections(d.emit.name, queue)) {
          this.Log.warn(
            `schedule ${d.name}: job ${d.emit.name} routes to queue connection '${c}' (BlackHoleQueueClient); its jobs are dropped and the runs fail after emitTimeout`,
          );
        }
      }
    }
    await super.resolve();
  }

  public all(): ScheduleDefinition[] {
    return [...this.definitions.values()];
  }

  public find(name: string): ScheduleDefinition | undefined {
    return this.definitions.get(name);
  }

  /**
   * Builds the definition of a schedule declared after `resolve()` (a lazily imported class). A loop
   * that booted earlier does not run it on a timer; manual and inline runs work.
   */
  public adopt(name: string): ScheduleDefinition {
    const known = this.definitions.get(name);
    if (known) return known;
    const declarations = getScheduleDeclarations().filter((d) => d.name === name);
    if (!declarations.length) throw new ScheduleNotFound(name);
    const [def] = buildDefinitions({
      declarations,
      config: this.config.schedules.filter((s) => s.name === name),
      tickMs: this.config.tick,
      validateParamsSchema: this.validateParamsSchema,
    });
    this.definitions.set(name, def);
    return def;
  }

  public get(name: string): ScheduleDefinition {
    const def = this.definitions.get(name);
    if (!def) throw new ScheduleNotFound(name);
    return def;
  }

  /** The container knows a class by its name: of two classes with one name, it would run the first it built for both. */
  protected sharedTaskProblems(defs: ScheduleDefinition[]): string[] {
    // the task of an emit schedule is never built, unless its class is registered and so served to a namesake
    const run = defs.filter((d) => !d.emit || (DI.getRegisteredTypes(d.task) ?? []).includes(d.task));
    return run.flatMap((d, i) => {
      const className = getTypeName(d.task);
      const other = run
        .slice(0, i)
        .find((o) => o.task !== d.task && getTypeName(o.task) === className && this.isShared(o.task) && this.isShared(d.task));
      return other
        ? [
            `schedules '${other.name}' and '${d.name}': their two classes have one name, ${className}, and the container would run one task for both; rename one of the two classes`,
          ]
        : [];
    });
  }

  /** Asks the root container, where the executor resolves tasks. A registered class is served to its namesakes too. */
  protected isShared(task: ScheduleDefinition['task']): boolean {
    return DI.check(task) || DI.RootContainer.extractDescriptor(task).resolver !== ResolveType.NewInstance;
  }

  /** Outside a tenant scope a bare name addresses the global instance, which a per-tenant schedule does not have. */
  public assertGlobalInstance(name: string): void {
    if (this.find(name)?.tenancy === 'each') throw new ScheduleTenantRequired(name);
  }
}
