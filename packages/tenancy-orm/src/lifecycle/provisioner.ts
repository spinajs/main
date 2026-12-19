import { randomBytes } from 'node:crypto';
import { Injectable } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import type { OrmDriver } from '@spinajs/orm';
import { isTenantId } from '@spinajs/tenancy';

import { askSchemaDriverAsync } from '../placed-read.js';
import { checkTenantSchema } from './placement.js';
import { isSchemaToken } from './state.js';

/** The comment of a tenant's schema: this, the tenant id, ':' and the token of the tenant's row. Nothing else writes it. */
export const TENANT_SCHEMA_MARK = 'spinajs:tenant:';

/** The comment of the tombstone a deletion leaves in place of the schema. */
export const DELETED_SCHEMA_MARK = 'spinajs:tenant-deleted:';

export interface TenantSchemaMark {
  readonly tenant: string;
  /** Held by one tenant row only (`lifecycle.schemaToken`): another installation's row with the same id has another. */
  readonly token: string;
  readonly deleted: boolean;
}

/** What `drop` did; on `blocked` and `busy` nothing was dropped, and `dependents` are the objects outside the schema, described. */
export type TenantSchemaDrop =
  | { readonly status: 'dropped' | 'absent' | 'busy' }
  | { readonly status: 'foreign'; readonly mark: TenantSchemaMark }
  | { readonly status: 'blocked'; readonly dependents: readonly string[] };

const MARK = /^spinajs:tenant(-deleted)?:([a-z0-9_-]{1,64}):([0-9a-f]{32})$/;

export const newSchemaToken = (): string => randomBytes(16).toString('hex');

/** A comment that is not a whole mark of this form (one without a token included) is no mark. */
export function schemaMarkOf(comment: unknown): TenantSchemaMark | null {
  const found = typeof comment === 'string' ? MARK.exec(comment) : null;
  return found === null ? null : { tenant: found[2], token: found[3], deleted: found[1] !== undefined };
}

function markText(prefix: string, tenant: string, token: string): string {
  if (!isTenantId(tenant)) throw new InvalidArgument(`tenancy-orm: ${JSON.stringify(tenant)} is not a tenant id`, 'tenant');
  if (!isSchemaToken(token)) throw new InvalidArgument('tenancy-orm: a schema token is 32 hex characters', 'token');
  return `${prefix}${tenant}:${token}`;
}

export const schemaMarkText = (tenant: string, token: string): string => markText(TENANT_SCHEMA_MARK, tenant, token);

/** Creates the schema of a tenant on one connection; the schema's mark says whose row it belongs to. */
export abstract class TenantProvisioner {
  /** Creates `schema` marked for this row; nothing when it carries that mark already; ResourceDuplicated when it exists otherwise. */
  public abstract create(driver: OrmDriver, schema: string, tenant: string, token: string): Promise<void>;

  /**
   * Drops `schema` when it carries this row's mark and nothing outside it depends on it, and leaves a tombstone of
   * that name over every relation it held; `foreign` for another row's schema, `blocked` with the dependents, `busy`
   * when its relations stay held past the lock timeout (nothing is dropped then); refuses one without a mark. One
   * transaction. Call it outside a transaction: inside one it runs as a savepoint, and its `SET LOCAL lock_timeout`
   * stays for the rest of the caller's transaction.
   */
  public abstract drop(driver: OrmDriver, schema: string, tenant: string, token: string): Promise<TenantSchemaDrop>;

  /** The mark of `schema`; null: it exists without a readable mark; undefined: it does not exist. */
  public abstract owner(driver: OrmDriver, schema: string): Promise<TenantSchemaMark | null | undefined>;
}

/** Through the connection's schema builder; PostgreSQL and PGlite answer its schema operations. */
@Injectable(TenantProvisioner)
export class SchemaTenantProvisioner extends TenantProvisioner {
  public async create(driver: OrmDriver, schema: string, tenant: string, token: string): Promise<void> {
    const expected = schemaMarkText(tenant, token);
    const mark = await this.owner(driver, schema);
    if (mark && !mark.deleted && mark.tenant === tenant && mark.token === token) return;
    if (mark === null) {
      throw new ResourceDuplicated(
        `tenancy-orm: the schema "${schema}" exists without a tenant mark, so it is not adopted. If it is the one this provisioning of tenant "${tenant}" began and holds nothing of anyone else, mark it: ${driver.schema().schemaCommentStatement(schema, expected)}; or drop it; then run provision() again`,
      );
    }
    if (mark !== undefined) throw new ResourceDuplicated(`tenancy-orm: the schema "${schema}" exists and is not the schema of tenant "${tenant}" (it carries the mark of ${mark.deleted ? 'a deleted tenant' : 'another tenant row'})`);
    // Of two creators, PostgreSQL refuses the second CREATE.
    await askSchemaDriverAsync(driver, () => driver.schema().createSchema(schema, (s) => s.comment(expected)).execute());
  }

  /** The most the drop waits for the lock on the schema's relations. */
  protected readonly lockTimeoutMs: number = 30_000;

  public async drop(driver: OrmDriver, schema: string, tenant: string, token: string): Promise<TenantSchemaDrop> {
    const live = schemaMarkText(tenant, token);
    const mark = await this.owner(driver, schema);
    if (mark === undefined) return { status: 'absent' };
    if (mark === null) {
      const relations = [...(await askSchemaDriverAsync(driver, () => driver.schema().tablesIn(schema)))].sort();
      throw new InvalidOperation(
        `tenancy-orm: the schema "${schema}" carries no tenant mark, so it is not dropped; it holds ${relations.length > 0 ? relations.join(', ') : 'no table'}, which a drop removes. If it is tenant "${tenant}"'s (created by hand or before the lifecycle), mark it: ${driver.schema().schemaCommentStatement(schema, live)}; then run the deletion again`,
      );
    }
    if (mark.tenant !== tenant || mark.token !== token) return { status: 'foreign', mark };
    if (mark.deleted) return { status: 'dropped' };
    // The driver reads the mark again once the relations are locked, and refuses the drop when it changed.
    return await askSchemaDriverAsync(driver, () =>
      driver
        .schema()
        .dropSchema(schema, {
          comment: live,
          tombstone: markText(DELETED_SCHEMA_MARK, tenant, token),
          refusal: `tenancy-orm: tenant ${tenant} was deleted; its schema holds no data`,
          lockTimeoutMs: this.lockTimeoutMs,
        })
        .execute(),
    );
  }

  public async owner(driver: OrmDriver, schema: string): Promise<TenantSchemaMark | null | undefined> {
    // Checked here too, so that no CREATE and above all no DROP ... CASCADE names `public`,
    // a system schema or the connection's own shared schema, whatever a tenant row holds.
    checkTenantSchema(schema, [driver]);
    const comment = await askSchemaDriverAsync(driver, () => driver.schema().schemaComment(schema));
    return comment === undefined ? undefined : schemaMarkOf(comment);
  }
}
