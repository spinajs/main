import { randomBytes } from 'node:crypto';
import { Injectable } from '@spinajs/di';
import { InvalidArgument, NotSupported, ResourceDuplicated } from '@spinajs/exceptions';
import { sqlDialectOf } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { isTenantId } from '@spinajs/tenancy';

import { checkTenantSchema } from './placement.js';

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

const MARK = /^spinajs:tenant(-deleted)?:([a-z0-9_-]{1,64}):([0-9a-f]{32})$/;
const TOKEN = /^[0-9a-f]{32}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export const newSchemaToken = (): string => randomBytes(16).toString('hex');

export const isSchemaToken = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value);

/** A comment that is not a whole mark of this form (one without a token included) is no mark. */
export function schemaMarkOf(comment: unknown): TenantSchemaMark | null {
  const found = typeof comment === 'string' ? MARK.exec(comment) : null;
  return found === null ? null : { tenant: found[2], token: found[3], deleted: found[1] !== undefined };
}

// The comment is written as a literal (COMMENT takes no parameter); an id and a token hold no quote.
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

  /** The mark of `schema`; null: it exists without a readable mark; undefined: it does not exist. */
  public abstract owner(driver: OrmDriver, schema: string): Promise<TenantSchemaMark | null | undefined>;
}

/** PostgreSQL and PGlite. */
@Injectable(TenantProvisioner)
export class SchemaTenantProvisioner extends TenantProvisioner {
  public async create(driver: OrmDriver, schema: string, tenant: string, token: string): Promise<void> {
    const name = this.quoted(driver, schema);
    const expected = schemaMarkText(tenant, token);
    const mark = await this.owner(driver, schema);
    if (mark && !mark.deleted && mark.tenant === tenant && mark.token === token) return;
    if (mark === null) {
      throw new ResourceDuplicated(
        `tenancy-orm: the schema "${schema}" exists without a tenant mark, so it is not adopted. If it is the one this provisioning of tenant "${tenant}" began and holds nothing of anyone else, mark it: COMMENT ON SCHEMA ${name} IS '${expected}'; or drop it; then run provision() again`,
      );
    }
    if (mark !== undefined) throw new ResourceDuplicated(`tenancy-orm: the schema "${schema}" exists and is not the schema of tenant "${tenant}" (it carries the mark of ${mark.deleted ? 'a deleted tenant' : 'another tenant row'})`);
    // One transaction: no process sees the schema without its mark. Of two creators, PostgreSQL refuses the second CREATE.
    await driver.transaction(async (tx) => {
      await tx.schema().raw(`CREATE SCHEMA ${name}`);
      await tx.schema().raw(`COMMENT ON SCHEMA ${name} IS '${expected}'`);
    });
  }

  public async owner(driver: OrmDriver, schema: string): Promise<TenantSchemaMark | null | undefined> {
    this.quoted(driver, schema);
    const rows: unknown = await driver.schema().raw(`SELECT obj_description(oid, 'pg_namespace') AS mark FROM pg_namespace WHERE nspname = ?`, [schema]);
    const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
    if (!isRecord(first)) return undefined;
    return schemaMarkOf(first.mark);
  }

  // The pattern admits no character that needs escaping inside double quotes.
  protected quoted(driver: OrmDriver, schema: string): string {
    if (sqlDialectOf(driver.constructor as abstract new (...args: never[]) => unknown)?.grammar !== 'PostgresQL') {
      throw new NotSupported(`tenancy-orm: connection ${driver.Options.Name} is not PostgreSQL or PGlite, and a tenant schema needs one (TEN006)`);
    }
    // Checked here too, so that no CREATE and above all no DROP ... CASCADE names `public`,
    // a system schema or the connection's own shared schema, whatever a tenant row holds.
    checkTenantSchema(schema, [driver]);
    return `"${schema}"`;
  }
}
