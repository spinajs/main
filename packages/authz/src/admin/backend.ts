import { Injectable, Singleton } from '@spinajs/di';

import type { AuthzCommandResult, AuthzTx } from '../contracts/admin.js';
import { AuthzConfigError } from '../contracts/errors.js';
import { engineLog, thrownError } from '../host/log.js';

/**
 * What a committed batch leaves under its idempotency key; rows[i] is the row command i wrote (for the sugar
 * methods), or null. Rows are redacted plain data; a backend that serialises them must give their Date fields
 * (expiresAt) back as Dates.
 */
export interface RememberedBatch {
  readonly results: readonly AuthzCommandResult[];
  readonly rows: readonly unknown[];
}

/** Where AuthzAdmin runs a batch: one transaction, the domain's version and the idempotency store. */
export abstract class AuthzAdminBackend {
  /** Commits when fn resolves, rolls back when it rejects (the rejection propagates). */
  abstract transaction<T>(domain: string, fn: (tx: AuthzTx) => Promise<T>): Promise<T>;
  /** Inside fn: bump authz_version(domain); the new version when the backend can tell it, which results carry as a consistency token. */
  abstract bumpVersion(domain: string, tx: AuthzTx): Promise<number | void>;
  /** The domain's version, the counter `bumpVersion` increments: the committed one, or with `tx` the one that transaction sees. */
  abstract readVersion(domain: string, tx?: AuthzTx): Promise<number>;
  /** What a committed batch stored under (domain, actorKey, key), unless older than its expiry. */
  abstract recall(domain: string, actorKey: string, key: string, now: Date): Promise<RememberedBatch | undefined>;
  /** Inside fn: store it; 'exists' when another batch stored the key first (the caller rolls back and recalls). */
  abstract remember(domain: string, actorKey: string, key: string, batch: RememberedBatch, expiresAt: Date, tx: AuthzTx): Promise<'stored' | 'exists'>;
}

/** The `driver` of a memory transaction; memory stores register how to undo each write. */
export interface MemoryTx {
  onRollback(undo: () => void): void;
}

class MemoryTxDriver implements MemoryTx {
  readonly undo: (() => void)[] = [];
  open = true;

  onRollback(undo: () => void): void {
    if (!this.open) throw new AuthzConfigError('memory transaction already ended; a write outside its transaction cannot be undone');
    if (typeof undo !== 'function') throw new AuthzConfigError('onRollback needs a function');
    this.undo.push(undo);
  }
}

/** The MemoryTx of a memory backend's transaction; a memory store under any other backend must fail loudly. */
export function memoryTx(tx: AuthzTx): MemoryTx {
  const driver = (tx as AuthzTx | undefined)?.driver;
  if (!(driver instanceof MemoryTxDriver)) throw new AuthzConfigError('a memory store needs a transaction of MemoryAuthzAdminBackend (authz.admin.backend)');
  return driver;
}

interface Remembered {
  readonly batch: RememberedBatch;
  readonly expiresAt: number;
}

const copy = <T>(v: T): T => structuredClone(v);

/**
 * Transactions run one at a time; a rollback undoes the writes in reverse order.
 * Memory stores write in place, so a reader outside the batch sees its writes before it commits or rolls back.
 */
@Singleton()
@Injectable(AuthzAdminBackend)
export class MemoryAuthzAdminBackend extends AuthzAdminBackend {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly versions = new Map<string, number>();
  private readonly remembered = new Map<string, Remembered>();
  private readonly log = engineLog('authz-admin');

  transaction<T>(_domain: string, fn: (tx: AuthzTx) => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.run(fn));
    this.queue = run.catch(() => undefined);
    return run;
  }

  async bumpVersion(domain: string, tx: AuthzTx): Promise<number> {
    const undo = memoryTx(tx);
    const had = this.versions.has(domain);
    const before = this.versions.get(domain) ?? 0;
    this.versions.set(domain, before + 1);
    undo.onRollback(() => (had ? this.versions.set(domain, before) : this.versions.delete(domain)));
    return before + 1;
  }

  /** The domain's version: the number of committed batches. */
  version(domain: string): number {
    return this.versions.get(domain) ?? 0;
  }

  async readVersion(domain: string): Promise<number> {
    return this.version(domain);
  }

  async recall(domain: string, actorKey: string, key: string, now: Date): Promise<RememberedBatch | undefined> {
    // The sweep runs here because remember() has no clock; AuthzAdmin recalls before every remember().
    const t = now.getTime();
    for (const [id, e] of this.remembered) if (e.expiresAt <= t) this.remembered.delete(id);
    const entry = this.remembered.get(entryKey(domain, actorKey, key));
    return entry ? copy(entry.batch) : undefined;
  }

  async remember(domain: string, actorKey: string, key: string, batch: RememberedBatch, expiresAt: Date, tx: AuthzTx): Promise<'stored' | 'exists'> {
    const undo = memoryTx(tx);
    const id = entryKey(domain, actorKey, key);
    // An expired entry is gone here: recall() sweeps them, and AuthzAdmin recalls before it remembers.
    if (this.remembered.has(id)) return 'exists';
    this.remembered.set(id, { batch: copy(batch), expiresAt: expiresAt.getTime() });
    undo.onRollback(() => this.remembered.delete(id));
    return 'stored';
  }

  private async run<T>(fn: (tx: AuthzTx) => Promise<T>): Promise<T> {
    const driver = new MemoryTxDriver();
    try {
      const out = await fn(Object.freeze({ driver }));
      driver.open = false;
      return out;
    } catch (e) {
      driver.open = false;
      for (const undo of driver.undo.reverse()) {
        try {
          undo();
        } catch (err) {
          this.log.error({ error: thrownError(err) }, 'authz admin: an undo of a rolled back memory transaction failed');
        }
      }
      throw e;
    }
  }
}

const entryKey = (domain: string, actorKey: string, key: string): string => JSON.stringify([domain, actorKey, key]);
