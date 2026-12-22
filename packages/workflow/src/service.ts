import { Autoinject, DI, Injectable, Singleton, type Constructor } from '@spinajs/di';
import { DbClock } from '@spinajs/durable';
import { InvalidArgument } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { UniqueViolation, type OrmDriver } from '@spinajs/orm';
import { v4 as uuidv4 } from 'uuid';
import { isTerminal, type SerializedError, type StartOptions, type StepMeta, type WorkflowInstanceDetail, type WorkflowInstanceView, type WorkflowStatus } from './contract.js';
import { WorkflowIdConflict, WorkflowNotFound, WorkflowNotRetryable, WorkflowStartConflict } from './errors.js';
import { missingVersions } from './health.js';
import { eventNameProblem, identifierProblem } from './identifier.js';
import { tryStringify } from '@spinajs/util';
import { instanceSnapshot, tellWorkflowListeners, type WorkflowLifecycleEvent } from './lifecycle.js';
import { WorkflowEventModel } from './models/WorkflowEventModel.js';
import { WorkflowInstanceModel } from './models/WorkflowInstanceModel.js';
import { WorkflowStepModel } from './models/WorkflowStepModel.js';
import { WorkflowRegistry, type WorkflowDefinition } from './registry.js';
import { SignalAuthorizer } from './signals.js';
import { scopedWorkflowDriver, workflowDriver } from './sql.js';
import { instanceRef, WorkflowTenancy } from './tenancy.js';
import { currentTraceParent } from './tracing.js';

export interface SignalOptions {
  principal?: string;
  dedupKey?: string;
}

export interface SignalResult {
  /** The signal was stored. */
  accepted: boolean;
  /** Why it was not: the instance has ended, the dedupKey was used, or the pending permissioned wait refused the signer. */
  reason?: 'ended' | 'duplicate' | 'forbidden';
}

export interface ListFilter {
  workflow?: string;
  status?: WorkflowStatus[];
  limit?: number;
  /** The last id of the previous page. */
  after?: string;
}

export interface MissingVersion {
  workflow: string;
  version: number;
  instances: number;
}

export abstract class WorkflowService {
  /** Idempotent on `opts.id`. */
  public abstract start<TInput>(workflow: string | Constructor<WorkflowDefinition<TInput>>, input: TInput, opts?: StartOptions): Promise<{ id: string; created: boolean }>;
  public abstract signal(instanceId: string, name: string, payload: unknown, opts?: SignalOptions): Promise<SignalResult>;
  public abstract cancel(instanceId: string, reason?: string): Promise<void>;
  /** failed → running from the failed step; compensation-failed → compensating from the failed compensation, keeping the failure it undoes. */
  public abstract retry(instanceId: string): Promise<void>;
  public abstract get(instanceId: string): Promise<WorkflowInstanceView | undefined>;
  /** The instance with its journal rows and its pending events. */
  public abstract details(instanceId: string): Promise<WorkflowInstanceDetail | undefined>;
  public abstract list(filter: ListFilter): Promise<WorkflowInstanceView[]>;
  public abstract health(): Promise<{ missingVersions: MissingVersion[] }>;
}

export function toView(r: WorkflowInstanceModel): WorkflowInstanceView {
  return {
    id: r.Id,
    workflow: r.Workflow,
    version: r.Version,
    status: r.Status,
    reason: r.Reason ?? null,
    input: r.Input ?? null,
    result: r.Result ?? null,
    error: r.Error ?? null,
    wakeAt: r.WakeAt ?? null,
    waitingFor: r.WaitingFor ?? null,
    attempt: r.Attempt,
    cancelRequested: !!r.CancelRequested,
    createdAt: r.CreatedAt,
    updatedAt: r.UpdatedAt,
    finishedAt: r.FinishedAt ?? null,
  };
}

const MAX_ID = 128;
const MAX_SIGNAL_NAME = 128;
const MAX_DEDUP_KEY = 128;
const MAX_PRINCIPAL = 200;
const MAX_REASON = 64;
const CANCELLABLE: WorkflowStatus[] = ['running', 'sleeping', 'waiting'];
const MAX_PAGE = 500;
const DEFAULT_PAGE = 50;
const RETRIED_KINDS = new Set(['step', 'emit']);

/**
 * Failed step and emit rows that no later recorded call saw. A failure the workflow caught and handled was delivered
 * before a recorded call was made (`Meta.after >= order`); it stays failed and replays as the recorded rejection.
 */
function unobservedFailures(rows: WorkflowStepModel[]): WorkflowStepModel[] {
  const seen = rows.reduce((max, r) => (r.Kind === 'compensate' ? max : Math.max(max, r.Meta?.after ?? -1)), -1);
  return rows.filter((r) => r.Status === 'failed' && RETRIED_KINDS.has(r.Kind) && !(r.Meta?.order !== undefined && seen >= r.Meta.order));
}

function jsonText(value: unknown, what: string): string | null {
  if (value === null || value === undefined) return null;
  const text = tryStringify(value);
  if (text === undefined) throw new InvalidArgument(`${what} must be representable as JSON`);
  return text;
}

function checkSignal(name: string, opts: SignalOptions): void {
  const problem = identifierProblem(name, MAX_SIGNAL_NAME) ?? eventNameProblem(name);
  if (problem) throw new InvalidArgument(`signal name ${problem}`);
  const dedup = opts.dedupKey === undefined ? undefined : identifierProblem(opts.dedupKey, MAX_DEDUP_KEY);
  if (dedup) throw new InvalidArgument(`signal dedupKey ${dedup}`);
  // UTF-16 units, never fewer than the code points varchar(200) counts
  if (opts.principal !== undefined && opts.principal.length > MAX_PRINCIPAL) throw new InvalidArgument(`signal principal must be at most ${MAX_PRINCIPAL} characters`);
}

@Singleton()
@Injectable(WorkflowService)
export class DefaultWorkflowService extends WorkflowService {
  @Autoinject(DbClock)
  protected Clock: DbClock;

  @Logger('WORKFLOW')
  protected Log: Log;

  protected synced?: Promise<number>;

  public async start<TInput>(workflow: string | Constructor<WorkflowDefinition<TInput>>, input: TInput, opts: StartOptions = {}): Promise<{ id: string; created: boolean }> {
    const def = (await this.registry()).resolveForStart(workflow, opts.version);
    const tenancy = this.tenancy();
    const tenant = tenancy.tenantForStart();
    const id = opts.id ?? uuidv4();
    const problem = identifierProblem(id, MAX_ID);
    if (problem) throw new InvalidArgument(`workflow instance id ${problem}`);
    const inputText = jsonText(input, 'workflow input');
    const now = await this.now();
    // resolves the Orm and checks the alias; the transaction belongs to the caller's scope
    await workflowDriver();
    const driver = scopedWorkflowDriver();
    const traceParent = currentTraceParent();
    try {
      // A savepoint inside the caller's transaction: on Postgres a failed INSERT would abort all of it.
      await driver.transaction(() =>
        WorkflowInstanceModel.create({
          Id: id,
          Workflow: def.name,
          Version: def.version,
          Status: 'running',
          Reason: null,
          Input: inputText,
          Result: null,
          Error: null,
          WakeAt: null,
          WaitingFor: null,
          Attempt: 0,
          ClaimedBy: null,
          ClaimedUntil: null,
          ClaimEpoch: 0,
          CancelRequested: false,
          CreatedAt: now,
          UpdatedAt: now,
          FinishedAt: null,
          TraceParent: traceParent,
          Tenant: tenant,
        }),
      );
    } catch (err) {
      const existing = await this.existingWorkflow(id);
      if (existing === undefined) throw err instanceof UniqueViolation ? new WorkflowStartConflict(id) : err;
      // before the name check: another tenant learns nothing about the instance
      tenancy.assertWritable({ id, tenant: existing.tenant }, 'start');
      if (existing.workflow !== def.name) throw new WorkflowIdConflict(id, existing.workflow, def.name);
      return { id, created: false };
    }
    await this.tellAfterCommit(driver, { type: 'instance.started', instance: instanceSnapshot({ Id: id, Workflow: def.name, Version: def.version, Tenant: tenant, TraceParent: traceParent }) });
    return { id, created: true };
  }

  public async get(instanceId: string): Promise<WorkflowInstanceView | undefined> {
    const row = await WorkflowInstanceModel.where('Id', instanceId).onPrimary().first();
    return row && this.readable(row) ? toView(row) : undefined;
  }

  public async details(instanceId: string): Promise<WorkflowInstanceDetail | undefined> {
    const view = await this.get(instanceId);
    if (!view) return undefined;
    const steps = await WorkflowStepModel.where('InstanceId', instanceId).onPrimary().orderBy('Seq');
    const events = await WorkflowEventModel.where({ InstanceId: instanceId, State: 'pending' }).onPrimary().orderBy('Id');
    return {
      ...view,
      steps: steps.map((s) => ({ seq: s.Seq, key: s.Key, kind: s.Kind, status: s.Status, attempt: s.Attempt, error: s.Error ?? null, startedAt: Number(s.StartedAt), finishedAt: s.FinishedAt === null ? null : Number(s.FinishedAt) })),
      pendingEvents: events.map((e) => ({ id: String(e.Id), name: e.Name, principal: e.Principal ?? null, receivedAt: Number(e.ReceivedAt) })),
    };
  }

  /**
   * D7: buffered until a wait consumes it; a wait of this name already pending with a permission checks the signer now as
   * well, and checks it again when it consumes the signal. The conditional flip wakes an instance that waits for exactly this name.
   */
  public async signal(instanceId: string, name: string, payload: unknown, opts: SignalOptions = {}): Promise<SignalResult> {
    checkSignal(name, opts);
    const payloadText = jsonText(payload, 'signal payload');
    // an empty principal is no principal: the authorizer sees `undefined` either way
    const principal = opts.principal === undefined || opts.principal === '' ? null : opts.principal;
    const now = await this.now();
    // resolves the Orm and checks the alias; the transaction belongs to the caller's scope
    await workflowDriver();
    const driver = scopedWorkflowDriver();
    if (await this.signerRefused(driver, instanceId, name, principal)) {
      // a resend stays harmless when the wait it was stored for is over and a later one of the name refuses its signer
      const resent = opts.dedupKey !== undefined && (await WorkflowEventModel.where({ InstanceId: instanceId, DedupKey: opts.dedupKey }).onPrimary().first()) !== undefined;
      return { accepted: false, reason: resent ? 'duplicate' : 'forbidden' };
    }
    return driver.transaction(async (): Promise<SignalResult> => {
      const row = await this.lockedInstance(instanceId);
      if (!row) throw new WorkflowNotFound(instanceId);
      this.tenancy().assertWritable(instanceRef(row), 'signal');
      if (isTerminal(row.Status)) return { accepted: false, reason: 'ended' };
      try {
        // a savepoint: on Postgres a failed INSERT would abort the whole transaction
        await driver.transaction(() =>
          WorkflowEventModel.create({
            InstanceId: instanceId,
            Name: name,
            Payload: payloadText,
            Principal: principal,
            DedupKey: opts.dedupKey ?? null,
            State: 'pending',
            ConsumedByKey: null,
            ReceivedAt: now,
          }),
        );
      } catch (err) {
        // a locking read: the snapshot of the caller's transaction can predate the commit of the signal that holds the key
        if (opts.dedupKey !== undefined && (await WorkflowEventModel.where({ InstanceId: instanceId, DedupKey: opts.dedupKey }).forShare().first())) return { accepted: false, reason: 'duplicate' };
        throw err;
      }
      const wake = { Status: 'running' as const, WakeAt: null, WaitingFor: null, UpdatedAt: now };
      const r = await WorkflowInstanceModel.update(wake).where({ Id: instanceId, Status: 'waiting', WaitingFor: name });
      if (r.RowsAffected === 0 && (await this.pendingWaits(instanceId, name)).length > 0) await WorkflowInstanceModel.update(wake).where({ Id: instanceId, Status: 'waiting', WaitingFor: '*' });
      await this.tellAfterCommit(driver, { type: 'instance.signalled', instance: instanceSnapshot(row), signal: name });
      return { accepted: true };
    });
  }

  /** WakeAt = now makes a parked instance due at once; a compensating or finished instance is left alone. */
  public async cancel(instanceId: string, reason = 'cancelled'): Promise<void> {
    const row = await WorkflowInstanceModel.where('Id', instanceId).onPrimary().first();
    if (!row) throw new WorkflowNotFound(instanceId);
    this.tenancy().assertWritable(instanceRef(row), 'cancel');
    const now = await this.now();
    // varchar(64) counts code points; cutting UTF-16 units could leave a lone surrogate, which has no UTF-8 encoding
    const stored = Array.from(reason).slice(0, MAX_REASON).join('');
    const r = await WorkflowInstanceModel.update({ CancelRequested: true, Reason: stored, WakeAt: now, UpdatedAt: now })
      .where('Id', instanceId)
      .whereIn('Status', CANCELLABLE);
    if (r.RowsAffected === 1) await this.tellAfterCommit(scopedWorkflowDriver(), { type: 'instance.cancel-requested', instance: instanceSnapshot(row) });
  }

  public async retry(instanceId: string): Promise<void> {
    const row = await WorkflowInstanceModel.where('Id', instanceId).onPrimary().first();
    if (!row) throw new WorkflowNotFound(instanceId);
    this.tenancy().assertWritable(instanceRef(row), 'retry');
    if (row.Status !== 'failed') throw new WorkflowNotRetryable(`workflow instance '${instanceId}' is ${row.Status}; only a failed instance can be retried`);
    if (row.Reason === 'timeout') throw new WorkflowNotRetryable(`workflow instance '${instanceId}' passed its deadline; a retry would fail it again at once`);
    const now = await this.now();
    // resolves the Orm and checks the alias; the transaction belongs to the caller's scope
    await workflowDriver();
    const driver = scopedWorkflowDriver();
    const compensation = row.Reason === 'compensation-failed';
    const details = (row.Error?.details ?? {}) as { original?: SerializedError | null; originalReason?: string | null };
    // a failed pass resumes with the failure it compensates for; CancelRequested still tells it to end cancelled
    const patch: Partial<WorkflowInstanceModel> = compensation
      ? { Status: 'compensating', Reason: details.originalReason ?? null, Error: details.original ?? null }
      : { Status: 'running', Reason: null, Error: null, CancelRequested: false };
    await driver.transaction(async () => {
      const r = await WorkflowInstanceModel.update({ ...patch, WakeAt: null, WaitingFor: null, FinishedAt: null, UpdatedAt: now }).where({ Id: instanceId, Status: 'failed' });
      if (r.RowsAffected !== 1) throw new WorkflowNotRetryable(`workflow instance '${instanceId}' changed while it was being retried`);
      const rows = await WorkflowStepModel.where('InstanceId', instanceId);
      // a retried pass leaves the step failure it undoes alone
      for (const step of compensation ? rows.filter((s) => s.Kind === 'compensate' && s.Status === 'failed') : unobservedFailures(rows)) {
        // a fresh attempt budget and no stale backoff; the replay gate reads Meta.after and the replay check Meta.call
        const { after, call } = step.Meta ?? {};
        await WorkflowStepModel.update({ Status: 'retrying', Attempt: 0, Meta: after === undefined ? null : { after, ...(call === undefined ? {} : { call }) } }).where('Id', step.Id);
      }
      await this.tellAfterCommit(driver, { type: 'instance.retry-requested', instance: instanceSnapshot(row) });
    });
  }

  public async list(filter: ListFilter): Promise<WorkflowInstanceView[]> {
    const query = WorkflowInstanceModel.query();
    const seen = this.tenancy().visibility();
    if (seen.kind === 'tenant') query.where('Tenant', seen.id);
    else if (seen.kind === 'none') query.whereNull('Tenant');
    if (filter.workflow !== undefined) query.where('Workflow', filter.workflow);
    if (filter.status?.length) query.whereIn('Status', filter.status);
    if (filter.after !== undefined) query.where('Id', '>', filter.after);
    const limit = Number.isFinite(filter.limit) ? Math.floor(filter.limit!) : DEFAULT_PAGE;
    const rows = await query.orderBy('Id').take(Math.min(Math.max(limit, 1), MAX_PAGE));
    return rows.map(toView);
  }

  public async health(): Promise<{ missingVersions: MissingVersion[] }> {
    return { missingVersions: await missingVersions(await this.registry()) };
  }

  /** `'*'` parks wait for several names; only a pending wait of this name may wake one (keys `wait:<name>#n`). */
  protected async pendingWaits(instanceId: string, name: string): Promise<StepMeta[]> {
    const rows = await WorkflowStepModel.where({ InstanceId: instanceId, Kind: 'wait', Status: 'pending' }).where('Key', '>=', `wait:${name}#`).where('Key', '<', `wait:${name}$`).onPrimary();
    return rows.map((r) => r.Meta ?? {});
  }

  /**
   * Feedback for the signer only: the wait asks again when it consumes the signal, so an authorizer that fails here
   * decides nothing. Asked before the signal's transaction: under its row lock a slow authorizer would hold back the
   * heartbeat, and one that awaits another caller's read would never end on SQLite.
   */
  protected async signerRefused(driver: OrmDriver, instanceId: string, name: string, principal: string | null): Promise<boolean> {
    const waits = await this.pendingWaits(instanceId, name);
    if (waits.length === 0 || waits.some((m) => m.permission === undefined)) return false;
    const row = await WorkflowInstanceModel.where('Id', instanceId).onPrimary().first();
    if (!row || isTerminal(row.Status)) return false;
    this.tenancy().assertWritable(instanceRef(row), 'signal');
    const ask = async (): Promise<boolean> => {
      const authorizer = await DI.resolve(SignalAuthorizer);
      for (const { permission, resource } of waits) {
        if (permission !== undefined && (await authorizer.authorize(principal ?? undefined, permission, resource, { instanceId, workflow: row.Workflow, event: name })) === true) return false;
      }
      return true;
    };
    // in the instance's tenant, as the wait asks
    const asInActivation = (): Promise<boolean> => this.tenancy().aroundActivation(instanceRef(row), ask);
    try {
      // a savepoint in the caller's transaction: on Postgres a failed query of the authorizer would abort all of it
      return await (driver.Transactions.Current === undefined ? asInActivation() : driver.transaction(asInActivation));
    } catch (err) {
      this.Log.warn(err instanceof Error ? err : new Error(String(err)), `workflow instance ${instanceId}: the signal authorizer failed for '${name}'; the signal is stored and checked when consumed`);
      return false;
    }
  }

  /** Locked until the signal commits, so it is ordered against the activation's fenced status write. */
  protected async lockedInstance(id: string): Promise<WorkflowInstanceModel | undefined> {
    return await WorkflowInstanceModel.where('Id', id).forUpdate().first();
  }

  /**
   * Inside a transaction the snapshot can predate a concurrent start that committed this id. A locking read sees
   * the latest committed row on InnoDB and on Postgres READ COMMITTED; Postgres REPEATABLE READ still cannot.
   */
  protected async existingWorkflow(id: string): Promise<{ workflow: string; tenant: string | null } | undefined> {
    const query = WorkflowInstanceModel.where('Id', id);
    const row = await (query.Driver.Transactions.Current === undefined ? query.onPrimary() : query.forShare()).first();
    return row ? { workflow: row.Workflow, tenant: row.Tenant ?? null } : undefined;
  }

  /** In the caller's async context, once the caller's own transaction (if any) commits; a rollback drops the event. */
  protected tellAfterCommit(driver: OrmDriver, event: WorkflowLifecycleEvent): Promise<void> {
    return driver.Transactions.afterCommit(() => tellWorkflowListeners(event, this.Log));
  }

  /** Resolved per call: a port registered after this singleton was built (`@spinajs/tenancy/workflow`) still applies. */
  protected tenancy(): WorkflowTenancy {
    return DI.resolve(WorkflowTenancy);
  }

  protected readable(row: WorkflowInstanceModel): boolean {
    const seen = this.tenancy().visibility();
    if (seen.kind === 'all') return true;
    return (row.Tenant ?? null) === (seen.kind === 'tenant' ? seen.id : null);
  }

  /** Resolved per call: an async registry injected into this sync service could arrive as a promise (doctor DI003). */
  protected registry(): Promise<WorkflowRegistry> {
    return Promise.resolve(DI.resolve(WorkflowRegistry));
  }

  /** Database time; the engine's tick re-syncs the same singleton clock. */
  protected async now(): Promise<number> {
    await (this.synced ??= this.Clock.sync().catch((e: unknown) => {
      this.synced = undefined;
      throw e;
    }));
    return this.Clock.now();
  }
}
