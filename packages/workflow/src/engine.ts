import { Config } from '@spinajs/configuration';
import { AsyncService, Autoinject, Container, Injectable, PerInstanceCheck, type IContainer, type IInstanceCheck } from '@spinajs/di';
import { Clock, DbClock, PROCESS_REPLICA_ID } from '@spinajs/durable';
import { InvalidArgument } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import type { OrmDriver } from '@spinajs/orm';
import { outboxConfig, outboxTargets, type IQueueOutboxConfig } from '@spinajs/queue';
import { WorkflowConnection } from './connection.js';
import { DueInstances } from './due.js';
import { WorkflowOutboxNotConfigured } from './errors.js';
import { identifierProblem } from './identifier.js';
import { ActivationRunner, type Activation } from './runner.js';
import { InstanceStore } from './store.js';
import type { WorkflowConfig } from './workflow-config.js';

export interface WorkflowEngineOptions {
  replicaId?: string;
}

const MAX_REPLICA_ID = 64;

/**
 * One replica's engine. `claimDue()` claims due instances with a fenced row lease and starts their activations; when
 * the next claim happens is the driver's business (`WorkflowWorker`). `tick()` also waits for them, for a caller that
 * drives the engine step by step (a test, the simulation harness).
 */
@PerInstanceCheck()
@Injectable()
export class WorkflowEngine extends AsyncService implements IInstanceCheck {
  @Logger('WORKFLOW')
  protected Log: Log;

  @Autoinject(Container)
  protected Container: IContainer;

  @Autoinject(DbClock)
  protected Clock: DbClock;

  @Autoinject(Clock)
  protected Timers: Clock;

  @Autoinject(WorkflowConnection)
  protected Connection: WorkflowConnection;

  @Config('workflow')
  protected Section: WorkflowConfig;

  @Config('queue.outbox')
  protected RawOutbox: IQueueOutboxConfig;

  public readonly replicaId: string;
  /** A copy taken once: an activation may outlive the container, whose `@Config` then throws. */
  protected config: WorkflowConfig;
  protected store: InstanceStore;
  protected due: DueInstances;
  protected runner: ActivationRunner;
  protected active = new Map<string, Activation>();
  /** Set by a crash: no further claims until the next `tick()`. */
  protected crashed = false;
  protected stopping = false;
  protected stopped?: Promise<void>;

  constructor(public readonly Options: WorkflowEngineOptions = {}) {
    super();
    this.replicaId = Options.replicaId ?? PROCESS_REPLICA_ID;
    const problem = identifierProblem(this.replicaId, MAX_REPLICA_ID);
    if (problem) throw new InvalidArgument(`workflow replicaId ${problem}`);
  }

  public __checkInstance__(creationOptions: unknown[]): boolean {
    const other = (creationOptions?.[0] ?? {}) as WorkflowEngineOptions;
    return (other.replicaId ?? PROCESS_REPLICA_ID) === this.replicaId;
  }

  public async resolve(): Promise<void> {
    const driver = this.Connection.root;
    this.config = this.clampConcurrency({ ...this.Section }, driver);
    this.store = this.Container.resolve(InstanceStore, [this.replicaId]);
    this.due = await this.Container.resolve(DueInstances, [this.store.lease, this.config.leaseTtl]);
    const outboxReady = this.outboxCovers(driver);
    if (!outboxReady && this.config.outbox === 'required') throw new WorkflowOutboxNotConfigured();
    this.runner = await this.Container.resolve(ActivationRunner, [this.store, this.config, outboxReady, () => this.crashAll()]);
    await this.Clock.sync();
    await super.resolve();
  }

  /**
   * Read through the outbox's own functions, and a connection is matched by its driver, because `workflow` is an alias
   * of a connection the outbox names differently.
   */
  protected outboxCovers(driver: OrmDriver): boolean {
    const outbox = outboxConfig(this.RawOutbox);
    if (!outbox.enabled) return false;
    return outboxTargets(this.Connection.Orm, outbox.connections).some((target) => target.driver === driver);
  }

  /** One transaction at a time (SQLite): a transactional step would block every other activation's heartbeat on this replica. */
  protected clampConcurrency(config: WorkflowConfig, driver: OrmDriver): WorkflowConfig {
    if (config.concurrency <= 1 || driver.supportedFeatures().concurrentTransactions !== false) return config;
    this.Log.warn(
      { concurrency: config.concurrency, driver: driver.Options.Driver },
      "workflow.concurrency ${concurrency} clamped to 1: the '${driver}' driver runs one transaction at a time, and a transactional step would stall every other activation's heartbeat",
    );
    return { ...config, concurrency: 1 };
  }

  /** Rejects with the first crash of an activation, once every activation settled: the replica is dead (crash contract). */
  public async tick(): Promise<void> {
    this.crashed = false;
    const crash = (await Promise.allSettled(await this.claimDue())).find((r) => r.status === 'rejected');
    if (crash) throw crash.reason;
  }

  /**
   * Fills the free slots with due instances and answers one promise per activation it started; each rejects only with
   * a crash. Two calls must not overlap: both would count the same free slots.
   */
  public async claimDue(): Promise<Promise<void>[]> {
    const launched: Promise<void>[] = [];
    if (this.stopping || this.crashed || this.active.size >= this.config.concurrency) return launched;
    const now = await this.Clock.sync();
    await this.due.warnMissingVersions(now);
    for (const row of await this.due.find(now, this.config.concurrency - this.active.size)) {
      if (this.stopping || this.crashed || this.active.size >= this.config.concurrency) break;
      if (this.active.has(row.Id)) continue;
      const claim = await this.store.lease.claim(this.store.target(row.Id), this.replicaId, this.config.leaseTtl, now, { Status: row.Status, WakeAt: row.WakeAt });
      if (!claim) continue;
      // a dead replica releases nothing: the lease expires on its own
      if (this.crashed) break;
      // stop() ran while this claim was in flight and would not wait for an activation launched after it
      if (this.stopping) {
        await this.store.release(row.Id, claim.epoch);
        break;
      }
      launched.push(this.launch(row.Id, claim.epoch, now));
    }
    return launched;
  }

  /** Aborts every activation as `shutdown` and waits for them at most `workflow.shutdownGrace`; later ticks do nothing. */
  public stop(): Promise<void> {
    return (this.stopped ??= this.shutdown());
  }

  protected async shutdown(): Promise<void> {
    this.stopping = true;
    const running = [...this.active.values()];
    for (const a of running) a.abort('shutdown');
    if (running.length === 0) return;
    const ac = new AbortController();
    await Promise.race([Promise.allSettled(running.map((a) => a.done)), this.Timers.sleep(this.config?.shutdownGrace ?? 0, ac.signal)]);
    ac.abort();
  }

  public async dispose(): Promise<void> {
    await this.stop();
  }

  protected launch(instanceId: string, epoch: number, claimedAt: number): Promise<void> {
    const activation = this.runner.start(instanceId, epoch, claimedAt);
    const done = activation.done.finally(() => this.active.delete(instanceId));
    // a crash may come while claimDue() still claims the next row, before its caller has this promise
    done.catch(() => undefined);
    this.active.set(instanceId, { ...activation, done });
    return done;
  }

  /** A dead replica: every activation on it stops writing, not only the one that saw the crash. */
  protected crashAll(): void {
    this.crashed = true;
    for (const a of this.active.values()) a.abort('crashed');
  }
}
