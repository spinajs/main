import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { InternalLogger } from '@spinajs/internal-logger';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { onTenantScopeChange } from '@spinajs/tenancy';

import { TENANCY_BRIDGES_TABLE } from '../connection.js';
import { lifecycleBridges } from './bridges.js';
import { tenancyDriver, tenancyDriverOf } from './record.js';

const moduleOf = (row: unknown): string => {
  if (row !== null && typeof row === 'object' && 'module' in row && typeof row.module === 'string') return row.module;
  throw new InvalidOperation(`tenancy-orm: a row of ${TENANCY_BRIDGES_TABLE} has no module name`);
};

/** Every bridge module some process of this installation was served with, sorted; a result it cannot read is refused. */
export async function knownBridges(): Promise<string[]> {
  return bridgesIn(await tenancyDriver());
}

async function bridgesIn(driver: OrmDriver): Promise<string[]> {
  const rows: unknown = await driver.select().from(TENANCY_BRIDGES_TABLE).columns(['module']);
  if (!Array.isArray(rows)) throw new InvalidOperation(`tenancy-orm: reading ${TENANCY_BRIDGES_TABLE} returned no rows list`);
  return rows.map(moduleOf).sort();
}

/** Adds `modules` to the installation's record; the record only grows. */
export async function recordKnownBridges(modules: readonly string[], now: number, through?: OrmDriver): Promise<void> {
  if (modules.length === 0) return;
  const driver = through ?? (await tenancyDriver());
  const known = new Set(await bridgesIn(driver));
  // spinajs-orm-ignore ORM102: a handful of modules, each written once per installation
  for (const module of modules) {
    if (known.has(module)) continue;
    try {
      await driver.insert().into(TENANCY_BRIDGES_TABLE).values({ module, first_seen: now });
    } catch (err) {
      // Another process wrote the same module at the same moment; anything else is an error.
      if (!(await bridgesIn(driver)).includes(module)) throw err;
    }
  }
}

const RETRY_ON_ENTRY_MS = 1000;

/**
 * Keeps the installation's record current with this process's bridges (READ-H2-4): written when a bridge registers
 * once the ORM is up, when the ORM resolves, and after a failed write again at the next registration, the next tenant
 * entered and the next export or deletion. A CLI process records what it has, which is never more than it can delete.
 */
class BridgeRecorder {
  private ormReady = false;
  /** A bridge registered, or a write failed, since the last write that succeeded. */
  private unwritten = true;
  private lastAttempt = 0;
  private queue: Promise<unknown> = Promise.resolve();

  public registered(): void {
    this.unwritten = true;
    if (this.ormReady) this.inBackground();
  }

  public ormResolved(): void {
    this.ormReady = true;
    this.inBackground();
  }

  public tenantEntered(): void {
    if (this.ormReady && this.unwritten && Date.now() - this.lastAttempt >= RETRY_ON_ENTRY_MS) this.inBackground();
  }

  /** One write after the one in flight; the caller gets its error. */
  public write(): Promise<string[]> {
    return this.enqueue(() => this.attempt());
  }

  private enqueue<T>(attempt: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(attempt);
    this.queue = next;
    return next;
  }

  /** `orm` is the one to write through, or none to resolve it. */
  private async attempt(orm?: Orm): Promise<string[]> {
    this.lastAttempt = Date.now();
    this.unwritten = false;
    try {
      const here = await lifecycleBridges();
      await recordKnownBridges(here, Date.now(), orm === undefined ? undefined : tenancyDriverOf(orm));
      return here;
    } catch (err) {
      this.unwritten = true;
      throw err;
    }
  }

  // Deferred: a registration runs while the bridge's module is still being imported, and the write resolves every part.
  private inBackground(): void {
    setImmediate(() => {
      this.enqueue(() => this.attemptThroughResolvedOrm()).catch((err: unknown) => {
        InternalLogger.error(
          { error: err },
          'tenancy-orm: this process could not record its lifecycle bridges in tenancy_bridges (run migrate-up); it tries again at the next bridge it registers, the next tenant it enters and the next export or deletion',
          'tenancy-orm',
        );
      });
    });
  }

  // Never resolves the Orm: resolved here, it boots as an application's Orm in a container a migration tool has yet to
  // migrate, or one whose app is gone. The write waits for the next trigger instead.
  private async attemptThroughResolvedOrm(): Promise<void> {
    const orm = DI.RootContainer.isResolved(Orm) ? DI.RootContainer.get(Orm) : null;
    if (orm) await this.attempt(orm);
  }
}

const recorder = new BridgeRecorder();

DI.on('di.registered.TenantDataPart', () => recorder.registered());
DI.on('di.registered.TenantLifecycleEvents', () => recorder.registered());
DI.on('di.resolved.Orm', (_container: unknown, orm: unknown) => {
  if (orm instanceof Orm) recorder.ormResolved();
});
onTenantScopeChange((_from, to) => {
  if (to?.kind === 'tenant') recorder.tenantEntered();
});

/** The bridges of this process, after adding them to the record. */
export function recordProcessBridges(): Promise<string[]> {
  return recorder.write();
}

/** This process's bridges written into the installation's record, and the record read back: both, or a refusal (READ-H2-4). */
export async function installationBridges(id: string, operation: 'export' | 'delete'): Promise<{ here: string[]; known: string[] }> {
  let reason: string;
  try {
    const here = await recordProcessBridges();
    const known = await knownBridges();
    const unrecorded = here.filter((module) => !known.includes(module));
    if (unrecorded.length === 0) return { here, known };
    reason = `${unrecorded.join(', ')} is not in it after the write`;
  } catch (err) {
    reason = err instanceof Error ? err.message : String(err);
  }
  throw new InvalidOperation(
    `tenancy-orm: the ${operation} of tenant "${id}" is refused: the installation's record of lifecycle bridges (table ${TENANCY_BRIDGES_TABLE}, migration TenancyBridges_2026_12_03_00_00_00) could not be written and read back (${reason}), and a ${operation} with a shorter list could leave a bridge's data out; run migrate-up, start the application once, and run it again`,
  );
}
