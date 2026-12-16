import { InvalidOperation } from '@spinajs/exceptions';

import type { TenantRecord } from './contracts.js';
import { currentTenant } from './scope.js';

/** Where an export goes: a file provider by name and a folder in it. */
export interface TenantExportTarget {
  readonly fs: string;
  readonly path: string;
}

export interface TenantExportWriter {
  /** Adds `lines` to `<path>/<file>`; the first call creates the file, also with no line. */
  append(file: string, lines: readonly string[]): Promise<void>;

  /** Writes `<path>/<file>` whole. */
  write(file: string, content: string): Promise<void>;
}

/** Opens the target of an export; the application registers one. */
export abstract class TenantExportStore {
  /** Refuses a target that holds anything: a finished export, or the files of one that stopped. An export never overwrites another. */
  public abstract open(target: TenantExportTarget): Promise<TenantExportWriter>;
}

export interface TenantDataPartContext {
  readonly tenant: TenantRecord;
  /** Exports a deletion keeps (`keepExport`): a part leaves what lies there in place. */
  readonly keep: readonly TenantExportTarget[];
}

/**
 * Data of a tenant that a package keeps outside the tenant models: teams, authz scopes, files. The lifecycle calls
 * every registered part, by `order`, inside `runInTenant(tenant.id)`.
 */
export abstract class TenantDataPart {
  /** Recorded as the deletion step `part:<name>`. */
  public abstract readonly name: string;

  public abstract readonly order: number;

  /**
   * The import an application writes to register this part (`@spinajs/tenancy-orm/teams`). The lifecycle records it on
   * the tenant's row, and a process that lacks it refuses to export or delete that tenant, naming it.
   */
  public abstract readonly module: string;

  /** Removes what the part keeps of the tenant; called again after a failure, so it must be safe to repeat. */
  public abstract purge(context: TenantDataPartContext): Promise<void>;

  /**
   * The final pass of a deletion: removes again what a writer added after `purge` ran, and answers how many items that
   * was, so a sweep that removed none proves the part holds nothing of the tenant. A part that cannot count keeps this
   * default: one more purge, and undefined.
   */
  public async sweep(context: TenantDataPartContext): Promise<number | undefined> {
    await this.purge(context);
    return undefined;
  }

  /** Writes what the part keeps of the tenant into the export, and answers how many items it wrote. */
  public export(_context: TenantDataPartContext, _target: TenantExportTarget, _writer: TenantExportWriter): Promise<number> {
    return Promise.resolve(0);
  }
}

/** A part removes data only of a tenant that is deleting, inside that tenant's own scope: the parts are exported classes. */
export function assertDeletingTenant(context: TenantDataPartContext, what: string): void {
  if (context.tenant.state !== 'deleting' || currentTenant()?.id !== context.tenant.id) {
    throw new InvalidOperation(`tenancy: ${what} of tenant "${context.tenant.id}" are removed only while it is deleting, inside its own scope`);
  }
}

/**
 * Sweeps `part` until a sweep removes nothing, at most `rounds` times; answers 0 then, or what the last sweep removed
 * when rows kept coming. A part that cannot count is swept once.
 */
export async function sweepTenantPart(part: TenantDataPart, context: TenantDataPartContext, rounds = 3): Promise<number> {
  let removed = 0;
  for (let round = 0; round < rounds; round++) {
    const swept = await part.sweep(context);
    if (swept === undefined || swept === 0) return 0;
    removed = swept;
  }
  return removed;
}
