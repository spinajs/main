import { AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { inspect } from 'node:util';
import { Configuration } from '@spinajs/configuration';
import { Autoinject, Container, DI, Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Log } from '@spinajs/log-common';

import { auditContext } from './context.js';
import { AUDIT_KINDS, AUDIT_OUTCOMES, AUDIT_WIDTHS, AuditService } from './contracts.js';
import { dataSubjectResolvers, firstDataSubject } from './data-subject.js';
import type { DataSubjectResolver } from './data-subject.js';
import type { AuditEvent, AuditInput, AuditStore, AuditTrail, AuditWriteMode, AuditWriteOptions, TrailConfig } from './contracts.js';
import { ERASURE } from './erasure.js';
import type { RecordErasure } from './erasure.js';
import { AuditConfigError, AuditEventRefused, AuditWriteFailed } from './errors.js';
import { quoted } from './guards.js';
import { canonicalJson } from './hash.js';
import { maskOf } from './mask.js';
import { auditStore } from './stores.js';
import { StoreAuditTrail } from './trail.js';
import { deferredConfig, trailConfig } from './trails.js';

// Confirmed and deferred writes run in this scope, outside the caller's async context: there they would roll back with
// the caller's transaction, and a flush timer would inherit the transaction of whoever buffered first. A store that
// answers AuditStore.joinsCaller true for a confirmed write accepts that rollback as the cost of joining.
const DETACHED = new AsyncResource('spinajs.audit');

interface Pending {
  readonly trail: TrailConfig;
  readonly store: AuditStore;
  readonly event: AuditEvent;
  readonly connection: string | undefined;
}

interface Way {
  readonly mode: AuditWriteMode;
  readonly onFailure: 'continue' | 'reject';
}

interface Flight {
  appending: boolean;
  tries: number;
}

const DEFERRED: Way = { mode: 'deferred', onFailure: 'continue' };

const isList = (input: AuditInput | readonly AuditInput[]): input is readonly AuditInput[] => Array.isArray(input);

// MySQL's PAD SPACE collations and MSSQL compare an action with trailing U+0020 equal to the reserved one.
function takesErasurePair(input: AuditInput): boolean {
  if (input.kind !== ERASURE.kind || typeof input.action !== 'string' || !input.action.startsWith(ERASURE.action)) return false;
  const padding = input.action.slice(ERASURE.action.length);
  return padding === ' '.repeat(padding.length);
}

function sized(name: string, value: string | undefined, max: number): void {
  if (value === undefined) return;
  const stored = escapedLength(value);
  if (value.length === 0 || stored > max) throw new AuditConfigError(`audit: ${name} must be 1 to ${max} characters${stored === value.length ? '' : ` (${stored} once its NUL characters are escaped)`}`);
}

/**
 * The length of the form `@spinajs/audit-orm` stores where text has no NUL: `%nul:`, then the text with `%25` and `%00`.
 * Measured on every engine, so a text that fits only unescaped is refused here and not lost at the store.
 */
function escapedLength(value: string): number {
  if (!value.includes('\0') && !value.startsWith('%nul:')) return value.length;
  return '%nul:'.length + value.length + 2 * (value.match(/[%\0]/g)?.length ?? 0);
}

function check(input: AuditInput): void {
  if (!AUDIT_KINDS.includes(input.kind)) throw new AuditConfigError(`audit: unknown kind ${JSON.stringify(input.kind)}`);
  if (input.outcome !== undefined && !AUDIT_OUTCOMES.includes(input.outcome)) throw new AuditConfigError(`audit: unknown outcome ${JSON.stringify(input.outcome)}`);
  sized('action', input.action, AUDIT_WIDTHS.action);
  sized('subject.type', input.subject?.type, AUDIT_WIDTHS.subject_type);
  sized('subject.id', input.subject?.id, AUDIT_WIDTHS.subject_id);
  sized('dataSubject', input.dataSubject, AUDIT_WIDTHS.data_subject);
  try {
    canonicalJson(input.data);
  } catch (err) {
    throw new AuditConfigError('audit: data cannot be written as JSON', undefined, undefined, err);
  }
}

function wayOf(trail: TrailConfig, options: AuditWriteOptions): Way {
  const onFailure = options.onFailure ?? trail.onFailure;
  const mode = options.mode ?? (onFailure === 'reject' ? 'confirmed' : 'deferred');
  if (mode === 'transactional' && options.transaction === undefined) throw new AuditConfigError(`audit: a transactional write to trail ${quoted(trail.name)} needs options.transaction`);
  if (mode === 'deferred' && onFailure === 'reject') throw new AuditConfigError(`audit: a deferred write cannot reject, and trail ${quoted(trail.name)} is written with onFailure 'reject'; use mode 'confirmed'`);
  return { mode, onFailure };
}

function stamped(inputs: readonly AuditInput[], container: IContainer): AuditEvent[] {
  const ctx = auditContext(container);
  const W = AUDIT_WIDTHS;
  const who = {
    actor: ctx.actor().slice(0, W.actor),
    onBehalfOf: ctx.onBehalfOf()?.slice(0, W.on_behalf_of),
    traceId: ctx.traceId()?.slice(0, W.trace_id),
    origin: ctx.origin()?.slice(0, W.origin),
    tenant: ctx.tenant()?.slice(0, W.tenant),
    decisionId: ctx.decisionId()?.slice(0, W.decision_id),
    idempotencyKey: ctx.idempotencyKey()?.slice(0, W.idempotency_key),
  };
  const now = new Date();
  let resolvers: readonly DataSubjectResolver[] | undefined;
  return inputs.map((input) => {
    check(input);
    const dataSubject = input.dataSubject ?? firstDataSubject((resolvers ??= dataSubjectResolvers(container)), input);
    return { id: randomUUID(), at: input.at ?? now, kind: input.kind, action: input.action, subject: input.subject, outcome: input.outcome ?? 'ok', ...who, dataSubject, data: input.data ?? {} };
  });
}

const LOST = 'audit: trail ${trail} lost ${count} event(s): ${ids}';
const UNCONFIRMED = 'audit: trail ${trail} gave up ${count} event(s) not confirmed in time; an append already under way may still store them: ${ids}';
const MISCONFIGURED = 'audit: trail ${trail} is misconfigured; dropped ${count} event(s): ${ids}';
const BLOCKED = 'audit: trail ${trail} is blocked behind an append that has not settled; its deferred events are dropped until it settles or blockCeilingMs has passed';
const UNORDERED = 'audit: trail ${trail} was blocked for ${blockedMs} ms and writes again; its events may now be stored out of order relative to the held append';
const STORED_LATE = 'audit: trail ${trail} stored ${count} event(s) it had given up on: ${ids}';
const FAILED_LATE = 'audit: trail ${trail} could not store ${count} event(s) it had given up on: ${ids}';
const UNKNOWN_JOIN = 'audit: trail ${trail} could not tell whether its store joins the caller; it writes detached';

const warn = (text: string): void => process.emitWarning(text, 'AuditWarning');
const idsOf = (events: readonly AuditEvent[]): string =>
  events
    .slice(0, 20)
    .map((e) => e.id)
    .join(',');

// Must not throw: a rejection value or a field may hold a bigint, a cycle or a throwing toString. An Error is written
// by name and message: a stack would take several lines per warning.
function fallbackText(message: string, fields: Record<string, unknown>, err: unknown): string {
  const brief = (v: unknown): unknown => (v instanceof Error ? String(v) : v);
  try {
    const named = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, brief(value)]));
    const why = err instanceof Error ? String(err) : inspect(err);
    return `audit: the logger "audit-pipeline" failed (${why}): ${message} ${inspect(named, { breakLength: Infinity })}`;
  } catch {
    return `audit: the logger "audit-pipeline" failed: ${message}`;
  }
}

interface Deadline {
  readonly signal: AbortSignal;
  readonly expired: Promise<never>;
  clear(): void;
}

function deadline(ms: number, mode: 'deferred' | 'confirmed' = 'deferred'): Deadline {
  const controller = new AbortController();
  const expired = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener('abort', () => reject(new AuditWriteFailed(`audit: a ${mode} write did not finish within ${ms} ms`)), { once: true });
  });
  void expired.catch(() => undefined);
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, expired, clear: () => clearTimeout(timer) };
}

function confirmTimeoutMs(container: IContainer): number {
  const value = container.get(Configuration)?.get<unknown>(['audit', 'confirmTimeoutMs']);
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 10000;
}

/** One per container: it reads `audit.*` and resolves its stores through the lineage of the container that resolved it. */
@PerChildInstance()
@Injectable(AuditService)
export class DefaultAuditService extends AuditService {
  @Autoinject(Container)
  protected Container!: IContainer;

  private readonly buffer: Pending[] = [];
  // Per trail and connection: an append given up on that may still store its batch.
  private readonly late = new Map<string, Promise<void>>();
  // Targets whose late append outlived a later batch's deadline, with the time the block began: their batches are
  // dropped unsent until it settles or blockCeilingMs has passed.
  private readonly blocked = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private draining: Promise<void> | undefined;
  // An error once resolving the logger failed: it is not resolved again on every line.
  private logger: Log | Error | undefined;
  // Events dropped in the current overflow of the buffer.
  private dropped = 0;
  private disposed = false;
  // Trails whose store could not tell whether it joins the caller; each is reported once.
  private readonly joinUnknown = new Set<string>();

  async record(input: AuditInput | readonly AuditInput[], options: AuditWriteOptions = {}): Promise<void> {
    const inputs = isList(input) ? input : [input];
    if (inputs.some(takesErasurePair)) throw new AuditConfigError(`audit: kind '${ERASURE.kind}' with action '${ERASURE.action}' is reserved for the record AuditTrail.forget writes; record this event under another action`);
    return this.submit(inputs, options);
  }

  private async submit(inputs: readonly AuditInput[], options: AuditWriteOptions): Promise<void> {
    const trail = trailConfig(options.trail, this.Container);
    const { mode, onFailure } = wayOf(trail, options);
    const store = await auditStore(trail, this.Container);
    if (mode === 'transactional' && store.joinsTransaction !== true) {
      throw new AuditConfigError(`audit: a transactional write to trail ${quoted(trail.name)} needs a store that joins the caller's transaction, and ${store.constructor.name} does not`);
    }

    const events = stamped(inputs, this.Container).map(maskOf(trail, options, this.Container));
    if (events.length === 0) return;
    if (mode === 'transactional') return this.joined(store, trail, events, options.transaction);
    if (mode === 'deferred') return this.defer(trail, store, events, options.connection);
    // Asked here, still in the caller's async context, which a joined write keeps.
    if (this.joinsCaller(store, trail, options.connection)) return this.withCaller(store, trail, events, onFailure, options.connection);
    await this.confirm(store, trail, events, onFailure, options.connection);
  }

  trail(name?: string): AuditTrail {
    const recordErasure: RecordErasure = (erasures, options) =>
      this.submit(
        erasures.map(({ subject, redacted, dataSubject }) => ({ ...ERASURE, subject, dataSubject, data: { redacted } })),
        { ...options, mode: 'confirmed' },
      );
    return new StoreAuditTrail(recordErasure, trailConfig(name, this.Container), this.Container);
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.draining ??= DETACHED.runInAsyncScope(() => this.drain());
    return this.draining;
  }

  public override async dispose(): Promise<void> {
    this.disposed = true;
    await this.flush();
    await super.dispose();
  }

  // Never retried: a second statement in a failed transaction cannot succeed on Postgres. Always rejects: the audited write must fail with its record.
  private async joined(store: AuditStore, trail: TrailConfig, events: readonly AuditEvent[], transaction: unknown): Promise<void> {
    try {
      await store.append({ trail, events, transaction });
    } catch (err) {
      if (err instanceof AuditWriteFailed || err instanceof AuditConfigError) throw err;
      throw new AuditWriteFailed(`audit: trail ${quoted(trail.name)} could not record ${events.length} event(s) in the transaction of the audited write`, err);
    }
  }

  private defer(trail: TrailConfig, store: AuditStore, events: readonly AuditEvent[], connection: string | undefined): Promise<void> {
    const { flushMs, maxBuffered } = deferredConfig(this.Container);
    const accepted = events.slice(0, Math.max(0, maxBuffered - this.buffer.length));
    const dropped = events.length - accepted.length;
    if (dropped > 0 && this.dropped === 0) {
      this.report('warn', { trail: trail.name, dropped }, 'audit: the deferred buffer is full; dropped ${dropped} event(s) of trail ${trail}');
    }
    this.dropped += dropped;
    for (const event of accepted) this.buffer.push({ trail, store, event, connection });
    // No timer may outlive the service: once disposed, an event is written before record() returns.
    if (this.disposed) return this.flush();
    this.timer ??= DETACHED.runInAsyncScope(() => setTimeout(() => void this.flush().catch((err: unknown) => warn(`audit: a background flush failed: ${String(err)}`)), flushMs).unref());
    return Promise.resolve();
  }

  private async drain(): Promise<void> {
    // Yields first: without it an empty buffer would clear `draining` before flush() has assigned it.
    await Promise.resolve();
    try {
      while (this.buffer.length > 0) {
        const batch = this.buffer.splice(0, deferredConfig(this.Container).maxBatch);
        if (this.dropped > 0) this.report('warn', { dropped: this.dropped }, 'audit: the deferred buffer has room again; ${dropped} event(s) were dropped while it was full');
        this.dropped = 0;
        await this.write(batch);
      }
    } finally {
      this.draining = undefined;
    }
  }

  private async write(batch: readonly Pending[]): Promise<void> {
    const byTarget = new Map<string, Pending[]>();
    for (const pending of batch) {
      // A trail name holds no space, so the key cannot mix two trails or two connections.
      const key = `${pending.trail.name} ${pending.connection ?? ''}`;
      const group = byTarget.get(key);
      if (group) group.push(pending);
      else byTarget.set(key, [pending]);
    }
    for (const [key, group] of byTarget) await this.send(key, group);
  }

  // The deadline stops the retries of a batch it gave up on. The append under way cannot be recalled, so the next
  // append to the same target first waits for it, within its own deadline: a call split at maxBatch keeps its order.
  // A late append that outlives that wait blocks the target until it settles, so later batches cost no deadline each;
  // after blockCeilingMs the order is given up and the target writes again.
  private async send(key: string, group: readonly Pending[]): Promise<void> {
    const { trail, store, connection } = group[0];
    const events = group.map((p) => p.event);
    const { timeoutMs, blockCeilingMs } = deferredConfig(this.Container);
    const since = this.blocked.get(key);
    if (since !== undefined && performance.now() - since < blockCeilingMs) return this.lost(trail, events, new AuditWriteFailed(`audit: trail ${quoted(trail.name)} is blocked behind an append that has not settled`));
    if (since !== undefined) {
      this.blocked.delete(key);
      this.late.delete(key);
      this.report('error', { trail: trail.name, connection, blockedMs: Math.round(performance.now() - since) }, UNORDERED);
    }
    const limit = deadline(timeoutMs);
    const flight = { appending: false, tries: 0 };
    let work: Promise<void> | undefined;
    try {
      await Promise.race([this.late.get(key), limit.expired]);
      work = this.each(store, trail, events, connection, limit.signal, flight);
      await Promise.race([work, limit.expired]);
    } catch (err) {
      if (work === undefined && limit.signal.aborted) this.block(key, trail, connection);
      if (work === undefined || !flight.appending) return this.lost(trail, events, err);
      this.wait(key, work, trail, events);
      this.lost(trail, events, err, UNCONFIRMED);
    } finally {
      limit.clear();
    }
  }

  private block(key: string, trail: TrailConfig, connection: string | undefined): void {
    // A late append that settled meanwhile has already unblocked the target; a block set now would never be lifted.
    if (!this.late.has(key)) return;
    this.blocked.set(key, performance.now());
    this.report('warn', { trail: trail.name, connection }, BLOCKED);
  }

  private wait(key: string, work: Promise<void>, trail: TrailConfig, events: readonly AuditEvent[]): void {
    const settled: Promise<void> = this.watch(work, trail, events, DEFERRED, () => {
      // Released at the ceiling, the target may already be blocked again behind a newer append.
      if (this.late.get(key) === settled) {
        this.late.delete(key);
        this.blocked.delete(key);
      }
    });
    this.late.set(key, settled);
  }

  // Logs once how an append given up on settled; never rejects. The caller of a reject trail was told the write failed,
  // so a landing it may have retried or rolled back around is an error.
  private watch(work: Promise<void>, trail: TrailConfig, events: readonly AuditEvent[], way: Way, before?: () => void): Promise<void> {
    const settle = (stored: boolean, error?: unknown): void => {
      before?.();
      const level = stored && way.onFailure === 'continue' ? 'warn' : 'error';
      this.report(level, { error, trail: trail.name, mode: way.mode, onFailure: way.onFailure, count: events.length, ids: idsOf(events) }, stored ? STORED_LATE : FAILED_LATE);
    };
    return work.then(
      () => settle(true),
      (err: unknown) => settle(false, err),
    );
  }

  private joinsCaller(store: AuditStore, trail: TrailConfig, connection: string | undefined): boolean {
    try {
      return store.joinsCaller?.(trail, connection) === true;
    } catch (err) {
      if (err instanceof AuditConfigError) throw err;
      if (!this.joinUnknown.has(trail.name)) this.report('warn', { error: err, trail: trail.name }, UNKNOWN_JOIN);
      this.joinUnknown.add(trail.name);
      return false;
    }
  }

  // A statement of the caller's transaction: it settles with it, so no deadline may abandon it to land later, and it is
  // tried once, as after a failure on Postgres no second statement in that transaction could succeed.
  private async withCaller(store: AuditStore, trail: TrailConfig, events: readonly AuditEvent[], onFailure: 'continue' | 'reject', connection: string | undefined): Promise<void> {
    try {
      await store.append({ trail, events, connection });
    } catch (err) {
      if (err instanceof AuditConfigError) throw err;
      if (onFailure === 'continue') return this.lost(trail, events, err);
      throw new AuditWriteFailed(`audit: trail ${quoted(trail.name)} could not record ${events.length} event(s) after 1 attempt(s)`, err);
    }
  }

  private async confirm(store: AuditStore, trail: TrailConfig, events: readonly AuditEvent[], onFailure: 'continue' | 'reject', connection: string | undefined): Promise<void> {
    const limit = deadline(confirmTimeoutMs(this.Container), 'confirmed');
    const flight = { appending: false, tries: 0 };
    // A caller told the write failed must find none of it stored.
    const work = DETACHED.runInAsyncScope(() => (onFailure === 'reject' ? this.attempt(store, trail, events, connection, limit.signal, flight) : this.each(store, trail, events, connection, limit.signal, flight)));
    try {
      await Promise.race([work, limit.expired]);
    } catch (err) {
      const late = limit.signal.aborted && flight.appending;
      if (late) void this.watch(work, trail, events, { mode: 'confirmed', onFailure });
      if (err instanceof AuditConfigError) throw err;
      if (onFailure === 'continue') return this.lost(trail, events, err, late ? UNCONFIRMED : LOST);
      throw new AuditWriteFailed(`audit: trail ${quoted(trail.name)} could not record ${events.length} event(s) after ${flight.tries} attempt(s)`, err);
    } finally {
      limit.clear();
    }
  }

  // An event the store cannot hold is lost alone: the others are appended one by one, in order.
  private async each(store: AuditStore, trail: TrailConfig, events: readonly AuditEvent[], connection: string | undefined, signal: AbortSignal, flight: Flight): Promise<void> {
    try {
      return await this.attempt(store, trail, events, connection, signal, flight);
    } catch (err) {
      if (!(err instanceof AuditEventRefused) || events.length === 1) throw err;
    }
    for (const [i, event] of events.entries()) {
      try {
        await this.attempt(store, trail, [event], connection, signal, flight);
      } catch (err) {
        if (!(err instanceof AuditEventRefused)) return this.lost(trail, events.slice(i), err);
        this.lost(trail, [event], err);
      }
    }
  }

  // `retry.attempts` counts every try, the first included. A configuration error or a refused event would fail every try alike.
  private async attempt(store: AuditStore, trail: TrailConfig, events: readonly AuditEvent[], connection: string | undefined, signal?: AbortSignal, flight: Flight = { appending: false, tries: 0 }): Promise<void> {
    for (let tries = 1; ; tries++) {
      try {
        flight.appending = true;
        flight.tries = tries;
        return await store.append({ trail, events, connection });
      } catch (err) {
        flight.appending = false;
        if (err instanceof AuditConfigError || err instanceof AuditEventRefused || tries >= trail.retry.attempts || signal?.aborted === true) throw err;
        await sleep(trail.retry.delayMs, undefined, { signal });
      }
    }
  }

  private lost(trail: TrailConfig, events: readonly AuditEvent[], err: unknown, message = LOST): void {
    this.report('error', { error: err, trail: trail.name, count: events.length, ids: idsOf(events) }, err instanceof AuditConfigError ? MISCONFIGURED : message);
  }

  // A log line must not change the outcome of a write: without a working logger the line becomes a process warning.
  private report(level: 'warn' | 'error', fields: Record<string, unknown>, message: string): void {
    try {
      const log = this.log();
      if (level === 'warn') log.warn(fields, message);
      else log.error(fields, message);
    } catch (err) {
      warn(fallbackText(message, fields, err));
    }
  }

  private log(): Log {
    if (this.logger instanceof Error) throw this.logger;
    if (this.logger !== undefined) return this.logger;
    try {
      const log = this.Container.resolve(Log, ['audit-pipeline']);
      this.logger = log;
      return log;
    } catch (err) {
      this.logger = err instanceof Error ? err : new Error('audit: the logger "audit-pipeline" cannot be resolved');
      throw err;
    }
  }
}

/** The audit service of `container`: one per container (see DefaultAuditService). */
export function audit(container: IContainer = DI.RootContainer): AuditService {
  return container.resolve(AuditService);
}
