import { AddDependencyForProperty, Autoinject, Injectable } from '@spinajs/di';
import type { Class, IContainer, IInjectDescriptor } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import { InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';
import { Clock, DbClock, DurableSystemClock, FaultInjector } from '@spinajs/durable';
import { parseDuration } from '@spinajs/util';
import { IdempotencyKeyReuse, IdempotencyLeases, IdempotencyService, IdempotencyStore as LeasedIdempotencyStore, OrmIdempotencyStore, fingerprintOf, idempotencyKey, idempotencyPrincipal, isCrash } from '@spinajs/idempotency';
import type { IdempotencyHandle, StoredReply } from '@spinajs/idempotency';
import { IdempotencyScopePart, idempotencyScopeParts } from '@spinajs/http';
import { SocketException } from '@spinajs/http-socket-common';
import type { CommandOutcome, IdempotentReply, ISocketIdempotencyClaim, ISocketIdempotencyConfig } from './interfaces.js';
import type { SocketConnection } from './connection.js';
import { isOutcomeUnknownAfter, outcomeUnknownAfter } from './context.js';
import { SocketErrorMapper } from './errors.js';
import { untilAborted } from './limits.js';
import { isStreamResult } from './stream.js';
import { fromStoredReply, hasBinary, toStoredReply } from './stored-reply.js';

const MAX_TIMER_MS = 2 ** 31 - 1;
const DEFAULT_LEASE = '30s';
// An instance built with `new` ( tests, a hand-wired server ) has no injected clock.
const SYSTEM_CLOCK = new DurableSystemClock();

function assertMaxEntries(maxEntries: unknown): asserts maxEntries is number {
  if (!(Number.isInteger(maxEntries) && (maxEntries as number) > 0)) {
    throw new RangeError(`http.socket.idempotency.maxEntries must be an integer above 0, got ${String(maxEntries)}`);
  }
}

export function assertIdempotencyConfig(options: ISocketIdempotencyConfig): void {
  // null binds sockets to the store of IdempotencyService
  if (options?.service != null && !(typeof options.service === 'string' && options.service.length > 0)) {
    throw new RangeError(`http.socket.idempotency.service must name an IdempotencyStore class or be null, got ${JSON.stringify(options?.service)}`);
  }

  if (!(typeof options.ttlMs === 'number' && options.ttlMs > 0 && options.ttlMs <= MAX_TIMER_MS)) {
    throw new RangeError(`http.socket.idempotency.ttlMs must be within (0, ${MAX_TIMER_MS}], got ${String(options.ttlMs)}`);
  }

  assertMaxEntries(options.maxEntries);

  if (options.lease !== undefined && !(leaseMsOf(options.lease) > 0)) {
    throw new RangeError(`http.socket.idempotency.lease must be above 0, got ${String(options.lease)}`);
  }
}

function leaseMsOf(lease: unknown): number {
  try {
    return parseDuration(lease as string | number, 'http.socket.idempotency.lease');
  } catch (err) {
    throw new RangeError(`http.socket.idempotency.lease must be a duration ( e.g. 30s ) or milliseconds above 0, got ${JSON.stringify(lease)}`, { cause: err });
  }
}

/**
 * The store sockets claim on: the IdempotencyStore of @spinajs/idempotency that `http.socket.idempotency.service`
 * names, built with the whole `http.socket.idempotency` object. `service: null` binds sockets to the store of
 * IdempotencyService (`idempotency.store`); the service is resolved only then, so a socket app on the default never
 * needs its database. Async, as `resolveNamedService` behind `@AutoinjectService` is: DI awaits a resolveFunc's promise.
 */
export async function resolveSocketIdempotencyStore(container: IContainer): Promise<LeasedIdempotencyStore> {
  const configuration = container.get(Configuration);
  if (!configuration) {
    throw new InvalidOperation('http.socket.idempotency.service: the Configuration of the container is not resolved');
  }
  const options = configuration.get<ISocketIdempotencyConfig>('http.socket.idempotency');
  if (options.service == null) {
    return (await container.resolve(IdempotencyService)).Store;
  }
  const types = (container.getRegisteredTypes<unknown>(LeasedIdempotencyStore) ?? []) as Array<{ name?: string }>;
  const type = types.find((t) => t.name === options.service);
  if (type) {
    return container.resolve(type as Class<unknown>, [options]) as LeasedIdempotencyStore;
  }
  const registered = types.map((t) => t.name ?? '').filter((name) => name !== '');

  throw new InvalidOption(`http.socket.idempotency.service ${JSON.stringify(options.service)}: no IdempotencyStore is registered under that name (registered: ${registered.join(', ') || 'none'})`);
}

function AutoinjectSocketIdempotencyStore(): PropertyDecorator {
  return AddDependencyForProperty((descriptor: IInjectDescriptor<unknown>, _target: Class<unknown>, propertyKey: string | symbol) => {
    descriptor.inject.push({
      autoinject: true,
      autoinjectKey: propertyKey,
      inject: LeasedIdempotencyStore,
      data: 'http.socket.idempotency',
      resolveFunc: (_data: string, container: IContainer) => resolveSocketIdempotencyStore(container),
    });
  }) as PropertyDecorator;
}

export { outcomeUnknownAfter };

/**
 * The value as socket.io sends it, so the live reply and every replay are the same payload: a toJSON
 * class becomes its JSON, a function property disappears. Throws for a value the wire cannot carry ( BigInt, a cycle ).
 */
function toWireValue(value: unknown): unknown {
  if (hasBinary(value)) {
    return structuredClone(value);
  }

  const text = JSON.stringify(value);
  return text === undefined ? undefined : JSON.parse(text);
}

/** Libraries reject with their own AbortError, or wrap the reason as `cause`, rather than rethrowing it. */
function isAbortOf(error: unknown, signal: AbortSignal): boolean {
  if (!signal.aborted) {
    return false;
  }

  const err = error as { name?: unknown; cause?: unknown } | null | undefined;
  return error === signal.reason || err?.name === 'AbortError' || err?.cause === signal.reason;
}

/** The idempotency stage and the ordering stage's `after` fence share this: one store, one key scheme, one set of local runs. */
@Injectable()
export class SocketIdempotency {
  @Logger('http-socket')
  protected Log: Log;

  @AutoinjectSocketIdempotencyStore()
  protected Store: LeasedIdempotencyStore;

  /** The lease when http.socket.idempotency.lease is not set; read as config, so IdempotencyService is not resolved for it. */
  @Config('idempotency.lease', { defaultValue: DEFAULT_LEASE })
  protected ServiceLease: string | number;

  @Config('http.socket.idempotency')
  protected Options: ISocketIdempotencyConfig;

  @Autoinject()
  protected Errors: SocketErrorMapper;

  @Autoinject(Array.ofType(IdempotencyScopePart))
  protected ScopeParts: IdempotencyScopePart[];

  @Autoinject(Clock)
  protected Timers: Clock;

  @Autoinject(DbClock)
  protected Time: DbClock;

  @Autoinject(FaultInjector)
  protected Faults: FaultInjector;

  /** Keys this instance runs: resolves with the stored reply, or null once the key was released. */
  protected local = new Map<string, Promise<IdempotentReply | null>>();

  protected bound?: { store: object; leases: IdempotencyLeases };

  protected synced?: Promise<unknown>;

  protected get leases(): IdempotencyLeases {
    if (this.bound?.store !== this.Store) {
      const timers = this.Timers ?? SYSTEM_CLOCK;
      const time = this.Time ?? timers;
      this.bound = {
        store: this.Store,
        leases: new IdempotencyLeases({
          store: this.Store,
          timers,
          now: () => time.now(),
          leaseMs: this.Options.lease !== undefined ? leaseMsOf(this.Options.lease) : parseDuration(this.ServiceLease ?? DEFAULT_LEASE, 'idempotency.lease'),
          faults: this.Faults,
          onRenewError: (error, key) => this.Log.warn({ error, key }, 'Renewing the idempotency lease of socket key ${key} failed; it is retried'),
        }),
      };
    }
    return this.bound.leases;
  }

  /**
   * A clientId is not a secret, so a stored reply must never reach another principal, nor a narrower credential of the
   * same one: idempotency runs before the policies, which enforce a ceiling or an impersonation's limits. The
   * IdempotencyScopePart parts (the tenant) come from the connection's context, which the handshake fixed.
   */
  public scope(connection: SocketConnection, key: string): string {
    const principal = idempotencyPrincipal(connection.principal);
    const parts = idempotencyScopeParts(this.ScopeParts, connection.context);
    return idempotencyKey({ namespace: 'socket', principal: JSON.stringify([principal, connection.clientId]), parts }, key);
  }

  /**
   * Binds a key to the request it was first sent with, as http's request fingerprint does: the scope holds no command
   * name, so the fingerprint stored with the claim refuses a reuse with another command or payload.
   */
  public fingerprint(name: string, payload: unknown): string {
    let request: string;
    try {
      request = JSON.stringify([name, payload]) ?? name;
    } catch {
      request = name;
    }
    return fingerprintOf(request);
  }

  public async completed(scoped: string): Promise<boolean> {
    await this.syncClock();
    return (await this.leases.peek(scoped))?.state === 'done';
  }

  /**
   * `handlerStarted` tells the claim when its handler started. A key held with another `fingerprint` answers
   * `failed_precondition`; a key stored without one ( before 4.0 ) replays as before.
   */
  public async begin(scoped: string, name: string, signal: AbortSignal, handlerStarted?: () => boolean, fingerprint?: string): Promise<{ reply: IdempotentReply } | { claim: ISocketIdempotencyClaim }> {
    await this.syncClock();
    let lookedAgain = false;

    for (;;) {
      const held = await this.leases.acquire(scoped, { namespace: 'socket', fingerprint }).catch((err: unknown) => {
        if (err instanceof IdempotencyKeyReuse) {
          throw new SocketException('failed_precondition', `command ${name}: this idempotency key was already used with a different command or payload`, { details: { reason: 'idempotency_key_reuse' } });
        }
        throw err;
      });

      if (held.state === 'claimed') {
        return { claim: this.claim(scoped, name, signal, held.handle, handlerStarted) };
      }

      if (held.state === 'done') {
        return { reply: this.replay(held.reply, name) };
      }

      const running = this.local.get(scoped);
      if (!running) {
        // the store may have answered just before a local run of the key finished and left `local`
        if (!lookedAgain) {
          lookedAgain = true;
          continue;
        }
        throw new SocketException('unavailable', `command ${name} with this idempotency key is running on another server instance`, { retryAfterMs: held.retryAfterMs });
      }

      const reply = await untilAborted(running, signal);
      if (reply) {
        return { reply };
      }
      // released by a run that produced no outcome: claim it again
    }
  }

  /** Lease times on a shared database store are database time; DbClock reads the offset once. */
  protected async syncClock(): Promise<void> {
    if (this.Store instanceof OrmIdempotencyStore && this.Time) {
      // a failed sync is tried again by the next command, not remembered
      await (this.synced ??= this.Time.sync().catch((err: unknown) => {
        this.synced = undefined;
        throw err;
      }));
    }
  }

  /**
   * The store contract cannot free a completed key, and running the command again would break at-most-once: a reply the
   * store kept but this instance cannot read is a final error, not an internal one.
   */
  protected replay(stored: StoredReply, name: string): IdempotentReply {
    try {
      return fromStoredReply(stored);
    } catch (err) {
      this.Log.error({ error: err, command: name }, 'Socket command ${command}: its stored idempotent reply cannot be read');
      throw new SocketException('failed_precondition', `command ${name} with this idempotency key already ran, and its stored reply cannot be read`);
    }
  }

  protected claim(scoped: string, name: string, signal: AbortSignal, handle: IdempotencyHandle, handlerStarted?: () => boolean): ISocketIdempotencyClaim {
    let publish!: (reply: IdempotentReply | null) => void;
    const mine = new Promise<IdempotentReply | null>((resolve) => (publish = resolve));
    this.local.set(scoped, mine);

    let answer: Promise<IdempotentReply | null> | null = null;
    let detached = false;
    const isStarted = () => handlerStarted?.() === true;

    // a released key can be claimed again before this cleanup runs: never drop the newer claim's entry
    const forget = () => {
      if (this.local.get(scoped) === mine) {
        this.local.delete(scoped);
      }
    };

    const finish = (outcome: CommandOutcome): Promise<IdempotentReply | null> =>
      (answer ??= this.record(handle, name, signal, outcome, isStarted()).then(
        (reply) => {
          forget();
          publish(reply);
          return reply;
        },
        // a key left claimed would refuse every resend until its lease ends
        (err: unknown) => {
          // a dead process releases nothing: the key frees itself when its lease ends
          if (isCrash(err)) {
            forget();
            publish(null);
            throw err;
          }
          this.Log.error({ error: err, command: name }, 'Socket command ${command}: recording its idempotent outcome failed, releasing its key');
          return handle
            .release()
            .catch((releaseErr: Error) => this.Log.error({ error: releaseErr, command: name }, 'Socket command ${command}: releasing its idempotency key failed'))
            .then(() => {
              forget();
              publish(null);
              throw err;
            });
        },
      ));

    return {
      lease: handle.signal,
      get started() {
        return isStarted();
      },
      scopedKey: scoped,
      settle: (outcome) => (detached ? Promise.resolve(null) : finish(outcome)),
      detach: (running) => {
        if (answer || detached) {
          return;
        }

        detached = true;
        running
          .then(
            (result) => finish({ result }),
            (error: unknown) => finish({ error }),
          )
          // logged by finish
          .catch(() => undefined);
      },
    };
  }

  protected async record(handle: IdempotencyHandle, name: string, signal: AbortSignal, outcome: CommandOutcome, started: boolean): Promise<IdempotentReply | null> {
    if ('error' in outcome && isCrash(outcome.error)) {
      return this.crashed(handle, outcome.error);
    }

    if ('result' in outcome) {
      // a stream reply cannot be replayed
      if (isStreamResult(outcome.result)) {
        return this.forgo(handle, name);
      }

      const reply: IdempotentReply = { ok: true, result: toWireValue(outcome.result) };
      await this.keep(handle, name, reply);
      return reply;
    }

    // the call's own deadline, cancel, disconnect or shutdown: the command produced no outcome
    if (isAbortOf(outcome.error, signal)) {
      if (started && isOutcomeUnknownAfter(signal.reason)) {
        this.Log.warn({ command: name }, 'Socket command ${command}: aborted by shutdown after its handler started; its idempotency key stays claimed until its lease ends, as it may have committed');
        await handle.abandon();
        return null;
      }
      return this.forgo(handle, name);
    }

    const error = this.Errors.toWire(outcome.error, `command ${name}`);
    // unauthenticated refuses the credential, not the command: the client keeps it queued and resends after a login
    if (error.retryable || error.code === 'unauthenticated') {
      return this.forgo(handle, name);
    }

    const reply: IdempotentReply = { ok: false, error: error.details === undefined ? error : { ...error, details: toWireValue(error.details) } };
    await this.keep(handle, name, reply);
    return reply;
  }

  /** The command ran, so its reply is answered even when the store cannot keep it; only a later resend runs it again. */
  protected async keep(handle: IdempotencyHandle, name: string, reply: IdempotentReply): Promise<void> {
    try {
      if (!(await handle.complete(toStoredReply(reply), this.Options.ttlMs))) {
        this.Log.warn({ command: name }, 'Socket command ${command}: its idempotency lease was lost before its reply was stored');
      }
    } catch (err) {
      if (isCrash(err)) {
        await this.crashed(handle, err);
      }
      this.Log.error({ error: err, command: name }, 'Socket command ${command}: storing its idempotent reply failed, releasing its key');
      await this.forgo(handle, name);
    }
  }

  /** Keeps the claim, which another instance takes over when its lease ends, and rethrows: neither stored nor released. */
  protected async crashed(handle: IdempotencyHandle, crash: unknown): Promise<never> {
    // abandon() rejects with a crash the heartbeat recorded, which is this one or an earlier one
    await handle.abandon().catch(() => undefined);
    throw crash;
  }

  /** Frees a key without a reply to keep. A failed release leaves the claim to its lease. */
  protected async forgo(handle: IdempotencyHandle, name: string): Promise<null> {
    try {
      await handle.release();
    } catch (err) {
      if (isCrash(err)) {
        throw err;
      }
      this.Log.error({ error: err, command: name }, 'Socket command ${command}: releasing its idempotency key failed');
    }
    return null;
  }
}
