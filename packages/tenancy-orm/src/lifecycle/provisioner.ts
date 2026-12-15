import { randomBytes } from 'node:crypto';
import { Injectable } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, NotSupported, ResourceDuplicated } from '@spinajs/exceptions';
import { sqlDialectOf } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { isTenantId } from '@spinajs/tenancy';

import { checkTenantSchema, tableNames } from './placement.js';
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

// What DROP SCHEMA ... CASCADE of schema ? would drop or change outside it: `doomed` is the
// pg_depend closure from the namespace, the set the DROP itself walks, so no kind of object is listed. An object lives
// where its catalog's namespace column says (pg_identify_object), where its internal owner lives (an owner that goes
// with the schema too is judged itself), and, without a namespace column, where everything it is attached to lives;
// with none of these it counts as outside. Also reported: an owner outside the set that PostgreSQL drops because a
// part or member of it is dropped, and a relation of the schema that is a partition or child of one outside it.
// Every lookup into a CTE is an uncorrelated IN, run as a hashed subplan: a correlated EXISTS scans the CTE per row
// (7 s instead of 0.25 s for a schema of 500 tables).
const DEPENDENTS_OUTSIDE = `
WITH RECURSIVE s AS (
  SELECT n.oid, n.oid::regnamespace::text AS name FROM pg_namespace n WHERE n.oid = to_regnamespace(?)
),
doomed(classid, objid, objsubid) AS (
  SELECT 'pg_namespace'::regclass::oid, s.oid, 0 FROM s
  UNION
  SELECT d.classid, d.objid, d.objsubid
  FROM pg_depend d JOIN doomed o ON d.refclassid = o.classid AND d.refobjid = o.objid AND (o.objsubid = 0 OR d.refobjsubid = o.objsubid)
),
owners AS (
  SELECT d.classid, d.objid, d.objsubid, d.deptype, d.refclassid, d.refobjid, d.refobjsubid,
    CASE WHEN d.refclassid = 'pg_namespace'::regclass::oid THEN d.refobjid::regnamespace::text
         ELSE (pg_identify_object(d.refclassid, d.refobjid, d.refobjsubid)).schema END AS place,
    ((d.refclassid, d.refobjid, 0) IN (SELECT classid, objid, objsubid FROM doomed)
      OR (d.refclassid, d.refobjid, d.refobjsubid) IN (SELECT classid, objid, objsubid FROM doomed)) AS dropped
  FROM doomed o JOIN pg_depend d ON d.classid = o.classid AND d.objid = o.objid AND d.objsubid = o.objsubid
  WHERE d.deptype IN ('i', 'e', 'a')
),
judged AS (
  SELECT o.classid, o.objid, o.objsubid,
    CASE
      WHEN o.classid = 'pg_namespace'::regclass::oid THEN o.objid = s.oid
      WHEN o.classid = 'pg_extension'::regclass::oid THEN false
      WHEN (o.classid, o.objid, o.objsubid) IN (SELECT classid, objid, objsubid FROM owners WHERE deptype = 'i')
        THEN (o.classid, o.objid, o.objsubid) NOT IN (SELECT classid, objid, objsubid FROM owners WHERE deptype = 'i' AND NOT dropped AND place IS DISTINCT FROM (SELECT name FROM s))
      WHEN (pg_identify_object(o.classid, o.objid, o.objsubid)).schema IS NOT NULL
        THEN (pg_identify_object(o.classid, o.objid, o.objsubid)).schema IN (s.name, 'pg_toast')
      ELSE (o.classid, o.objid, o.objsubid) IN (SELECT classid, objid, objsubid FROM owners WHERE deptype = 'a')
        AND (o.classid, o.objid, o.objsubid) NOT IN (SELECT classid, objid, objsubid FROM owners WHERE deptype = 'a' AND place IS DISTINCT FROM (SELECT name FROM s))
    END AS inside
  FROM doomed o, s
)
SELECT DISTINCT found.object FROM (
  SELECT coalesce(pg_describe_object(j.classid, j.objid, j.objsubid), format('object %s/%s/%s, dropped while it was read', j.classid, j.objid, j.objsubid)) AS object FROM judged j WHERE NOT j.inside
  UNION ALL
  SELECT coalesce(pg_describe_object(w.refclassid, w.refobjid, w.refobjsubid) || ', which ' || pg_describe_object(w.classid, w.objid, w.objsubid) || ' is part of', format('object %s/%s/%s, dropped while it was read', w.refclassid, w.refobjid, w.refobjsubid))
  FROM owners w WHERE w.deptype IN ('i', 'e') AND NOT w.dropped
  UNION ALL
  SELECT pg_describe_object('pg_class'::regclass::oid, i.inhrelid, 0) || ', a partition or child of ' || pg_describe_object('pg_class'::regclass::oid, i.inhparent, 0)
  FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent, s
  WHERE c.relnamespace = s.oid AND p.relnamespace <> s.oid
) found
ORDER BY 1`;

const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** A lock of the drop (its LOCK, or the DROP's own) was not granted within `lockTimeoutMs`; thrown inside the transaction so that it rolls back. */
class RelationsHeld extends Error {}

/** SQLSTATE 55P03 (`lock_timeout` ran out) on the error or its cause, as the drivers wrap it (`inner`, `cause`). */
function lockNotGranted(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; isRecord(current) && depth < 5; depth++) {
    if (current.code === '55P03') return true;
    current = current.inner ?? current.cause;
  }
  return false;
}

// No views: LOCK TABLE of a view also locks every relation its query reads, shared tables included.
const LOCKED_KINDS = "'r', 'p', 'm', 'f'";
// Sequences too: an unqualified nextval() of a held connection then fails instead of reaching a shared sequence.
const TOMBSTONED_KINDS = "'r', 'p', 'v', 'm', 'f', 'S'";

async function relationsOf(driver: OrmDriver, schema: string, kinds: typeof LOCKED_KINDS | typeof TOMBSTONED_KINDS): Promise<string[]> {
  const rows: unknown = await driver.schema().raw(`SELECT c.relname AS name FROM pg_class c WHERE c.relnamespace = to_regnamespace(?) AND c.relkind IN (${kinds})`, [schema]);
  return Array.isArray(rows) ? rows.flatMap((row: unknown) => (isRecord(row) && typeof row.name === 'string' ? [row.name] : [])).sort() : [];
}

async function dependentsOutside(driver: OrmDriver, schema: string): Promise<string[]> {
  const rows: unknown = await driver.schema().raw(DEPENDENTS_OUTSIDE, [schema]);
  // A row it cannot read is an object it cannot name: it blocks, it never reads as "nothing outside".
  return Array.isArray(rows) ? rows.map((row: unknown) => (isRecord(row) && typeof row.object === 'string' ? row.object : 'an object the catalog could not describe')) : [];
}

const MARK = /^spinajs:tenant(-deleted)?:([a-z0-9_-]{1,64}):([0-9a-f]{32})$/;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export const newSchemaToken = (): string => randomBytes(16).toString('hex');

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

  /** The most the drop waits for the lock on the schema's relations. */
  protected readonly lockTimeoutMs: number = 30_000;

  public async drop(driver: OrmDriver, schema: string, tenant: string, token: string): Promise<TenantSchemaDrop> {
    const name = this.quoted(driver, schema);
    const live = schemaMarkText(tenant, token);
    // The mark is read and the schema dropped and replaced in one transaction of one client.
    try {
      return await driver.transaction(async (tx): Promise<TenantSchemaDrop> => {
        const mark = await this.owner(tx, schema);
        if (mark === undefined) return { status: 'absent' };
        if (mark === null) {
          const relations = (await tableNames(tx, schema)).sort();
          throw new InvalidOperation(
            `tenancy-orm: the schema "${schema}" carries no tenant mark, so it is not dropped; it holds ${relations.length > 0 ? relations.join(', ') : 'no table'}, which a drop removes. If it is tenant "${tenant}"'s (created by hand or before the lifecycle), mark it: COMMENT ON SCHEMA ${name} IS '${live}'; then run the deletion again`,
          );
        }
        if (mark.tenant !== tenant || mark.token !== token) return { status: 'foreign', mark };
        if (mark.deleted) return { status: 'dropped' };
        // Until the commit no other session can create a view, a foreign key or a trigger on these relations; a unit of
        // work still holding one of them makes the drop answer busy after the timeout instead of waiting without end.
        await tx.schema().raw(`SET LOCAL lock_timeout = '${this.lockTimeoutMs}ms'`);
        const locked = await relationsOf(tx, schema, LOCKED_KINDS);
        if (locked.length > 0) {
          try {
            // ONLY: an inheritance child outside the schema is not locked; the dependents check names it.
            await tx.schema().raw(`LOCK TABLE ${locked.map((relation) => `ONLY ${name}.${quoteIdent(relation)}`).join(', ')} IN ACCESS EXCLUSIVE MODE`);
          } catch (err) {
            if (lockNotGranted(err)) throw new RelationsHeld();
            throw err;
          }
        }
        await tx.schema().raw(`DO $$ BEGIN IF obj_description(to_regnamespace('${schema}'), 'pg_namespace') IS DISTINCT FROM '${live}' THEN RAISE EXCEPTION 'tenancy-orm: the mark of schema ${schema} changed during its deletion'; END IF; END $$`);
        const dependents = await dependentsOutside(tx, schema);
        if (dependents.length > 0) return { status: 'blocked', dependents };
        // A relation created after the lock goes with the schema too, so it gets its view.
        const tombstoned = await relationsOf(tx, schema, TOMBSTONED_KINDS);
        try {
          await tx.schema().raw(`DROP SCHEMA ${name} CASCADE`);
        } catch (err) {
          // A sequence of the schema is not taken by LOCK TABLE; its holder makes the DROP wait instead.
          if (lockNotGranted(err)) throw new RelationsHeld();
          throw err;
        }
        await this.writeTombstone(tx, name, tenant, token, tombstoned);
        return { status: 'dropped' };
      });
    } catch (err) {
      if (err instanceof RelationsHeld) return { status: 'busy' };
      throw err;
    }
  }

  /**
   * A connection another process still holds resolves names through its search path; with a view of every
   * name the schema held, a statement on any of them fails instead of falling through to a shared table of that name.
   */
  protected async writeTombstone(tx: OrmDriver, name: string, tenant: string, token: string, relations: readonly string[]): Promise<void> {
    await tx.schema().raw(`CREATE SCHEMA ${name}`);
    await tx.schema().raw(`COMMENT ON SCHEMA ${name} IS '${markText(DELETED_SCHEMA_MARK, tenant, token)}'`);
    // A search path skips a schema its role has no USAGE on: without this, a connection of another role would fall
    // through the new, ungranted schema to the shared tables. The tombstone holds no data.
    await tx.schema().raw(`GRANT USAGE ON SCHEMA ${name} TO PUBLIC`);
    await tx.schema().raw(`CREATE FUNCTION ${name}.spinajs_tenant_deleted() RETURNS integer LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'tenancy-orm: tenant ${tenant} was deleted; its schema holds no data'; END $f$`);
    for (const relation of relations) {
      await tx.schema().raw(`CREATE VIEW ${name}.${quoteIdent(relation)} AS SELECT ${name}.spinajs_tenant_deleted() AS deleted`);
    }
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
