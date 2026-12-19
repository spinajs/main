import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { SchemaOperations } from '@spinajs/orm';
import type { ISchemaDrop, OrmDriver, SchemaDropResult } from '@spinajs/orm';
import pg from 'pg';

import { pgEscapeIdentifier } from './statements.js';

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

// No views: LOCK TABLE of a view also locks every relation its query reads, outside the schema too.
const LOCKED_KINDS = "'r', 'p', 'm', 'f'";
// Sequences too: an unqualified nextval() of a held connection then fails instead of reaching a sequence of a later schema.
const TOMBSTONED_KINDS = "'r', 'p', 'v', 'm', 'f', 'S'";

// A name PostgreSQL keeps as written without quotes, of at most NAMEDATALEN - 1 bytes (ASCII only, so characters are bytes).
const UNQUOTED_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const SYSTEM_SCHEMAS = new Set(['public', 'information_schema']);

/** A lock of the drop (its LOCK, or the DROP's own) was not granted within the timeout; thrown inside the transaction so that it rolls back. */
class RelationsHeld extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** SQLSTATE 55P03 (`lock_timeout` ran out) on the error or its cause, as the drivers wrap it (`inner`, `cause`). */
function lockNotGranted(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; isRecord(current) && depth < 5; depth++) {
    if (current.code === '55P03') return true;
    current = current.inner ?? current.cause;
  }
  return false;
}

const namesOf = (rows: unknown): string[] => (Array.isArray(rows) ? rows.flatMap((row: unknown) => (isRecord(row) && typeof row.name === 'string' ? [row.name] : [])) : []);

/** PostgreSQL and PGlite. */
export class PostgresSchemaOperations extends SchemaOperations {
  public async comment(schema: string): Promise<string | null | undefined> {
    return await this.commentOn(this.driver, schema);
  }

  public async create(schema: string, comment: string | undefined): Promise<void> {
    if (comment === undefined) {
      await this.driver.schema().raw(`CREATE SCHEMA ${pgEscapeIdentifier(schema)}`);
      return;
    }

    // One transaction: no session sees the schema without its comment. Of two creators, PostgreSQL refuses the second CREATE.
    await this.driver.transaction(async (tx) => {
      await tx.schema().raw(`CREATE SCHEMA ${pgEscapeIdentifier(schema)}`);
      await tx.schema().raw(this.commentStatement(schema, comment));
    });
  }

  public commentStatement(schema: string, comment: string): string {
    return `COMMENT ON SCHEMA ${pgEscapeIdentifier(schema)} IS ${pg.escapeLiteral(comment)}`;
  }

  public nameRefusal(schema: string): string | undefined {
    if (!UNQUOTED_NAME.test(schema)) return 'only a-z, 0-9 and "_", not starting with a digit, at most 63 bytes';
    if (schema.startsWith('pg_')) return 'pg_* names are reserved for system schemas';
    if (SYSTEM_SCHEMAS.has(schema)) return `${schema} is a schema PostgreSQL makes itself`;
    return undefined;
  }

  public async drop(schema: string, drop: ISchemaDrop): Promise<SchemaDropResult> {
    if (!Number.isInteger(drop.lockTimeoutMs) || drop.lockTimeoutMs < 1) {
      throw new InvalidArgument(`postgres: the lock timeout of a schema drop is a whole number of milliseconds above 0, not ${drop.lockTimeoutMs}`);
    }
    const name = pgEscapeIdentifier(schema);
    try {
      return await this.driver.transaction(async (tx): Promise<SchemaDropResult> => {
        // Until the commit no other session can create a view, a foreign key or a trigger on these relations; a
        // session still holding one of them makes the drop answer busy after the timeout instead of waiting without end.
        await tx.schema().raw(`SET LOCAL lock_timeout = '${drop.lockTimeoutMs}ms'`);
        const locked = await this.relationsOf(tx, schema, LOCKED_KINDS);
        if (locked.length > 0) {
          try {
            // ONLY: an inheritance child outside the schema is not locked; the dependents check names it.
            await tx.schema().raw(`LOCK TABLE ${locked.map((relation) => `ONLY ${name}.${pgEscapeIdentifier(relation)}`).join(', ')} IN ACCESS EXCLUSIVE MODE`);
          } catch (err) {
            if (lockNotGranted(err)) throw new RelationsHeld();
            throw err;
          }
        }
        // Read again under the locks: the caller's read of the comment happened before them.
        if ((await this.commentOn(tx, schema)) !== drop.comment) {
          throw new InvalidOperation(`postgres: the comment of schema ${schema} changed before it was dropped, so it was not dropped`);
        }
        const dependents = await this.dependentsOutside(tx, name);
        if (dependents.length > 0) return { status: 'blocked', dependents };
        // A relation created after the lock goes with the schema too, so it gets its view.
        const tombstoned = await this.relationsOf(tx, schema, TOMBSTONED_KINDS);
        try {
          await tx.schema().raw(`DROP SCHEMA ${name} CASCADE`);
        } catch (err) {
          // A sequence of the schema is not taken by LOCK TABLE; its holder makes the DROP wait instead.
          if (lockNotGranted(err)) throw new RelationsHeld();
          throw err;
        }
        await this.writeTombstone(tx, schema, drop, tombstoned);
        return { status: 'dropped' };
      });
    } catch (err) {
      if (err instanceof RelationsHeld) return { status: 'busy', hint: 'a session idle in a transaction shows in pg_stat_activity' };
      throw err;
    }
  }

  /**
   * A connection another process still holds resolves names through its search path; with a view of every name the
   * schema held, a statement on any of them fails instead of falling through to a table of that name in a later schema.
   */
  protected async writeTombstone(tx: OrmDriver, schema: string, drop: ISchemaDrop, relations: readonly string[]): Promise<void> {
    const name = pgEscapeIdentifier(schema);
    await tx.schema().raw(`CREATE SCHEMA ${name}`);
    await tx.schema().raw(this.commentStatement(schema, drop.tombstone));
    // A search path skips a schema its role has no USAGE on: without this, a connection of another role would fall
    // through the new, ungranted schema to the tables of a later one. The tombstone holds no data.
    await tx.schema().raw(`GRANT USAGE ON SCHEMA ${name} TO PUBLIC`);
    // USING MESSAGE: a format string would read a % of the refusal as a placeholder.
    await tx.schema().raw(`CREATE FUNCTION ${name}.spinajs_schema_dropped() RETURNS integer LANGUAGE plpgsql AS ${pg.escapeLiteral(`BEGIN RAISE EXCEPTION USING MESSAGE = ${pg.escapeLiteral(drop.refusal)}; END`)}`);
    for (const relation of relations) {
      await tx.schema().raw(`CREATE VIEW ${name}.${pgEscapeIdentifier(relation)} AS SELECT ${name}.spinajs_schema_dropped() AS dropped`);
    }
  }

  protected async dependentsOutside(tx: OrmDriver, name: string): Promise<string[]> {
    const rows: unknown = await tx.schema().raw(DEPENDENTS_OUTSIDE, [name]);
    // A row it cannot read is an object it cannot name: it blocks, it never reads as "nothing outside".
    return Array.isArray(rows) ? rows.map((row: unknown) => (isRecord(row) && typeof row.object === 'string' ? row.object : 'an object the catalog could not describe')) : [];
  }

  protected async commentOn(driver: OrmDriver, schema: string): Promise<string | null | undefined> {
    const rows: unknown = await driver.schema().raw(`SELECT obj_description(oid, 'pg_namespace') AS comment FROM pg_catalog.pg_namespace WHERE nspname = ?`, [schema]);
    const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
    if (!isRecord(first)) return undefined;
    return typeof first.comment === 'string' ? first.comment : null;
  }

  protected async relationsOf(driver: OrmDriver, schema: string, kinds: typeof LOCKED_KINDS | typeof TOMBSTONED_KINDS): Promise<string[]> {
    const rows: unknown = await driver.schema().raw(`SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ? AND c.relkind IN (${kinds})`, [schema]);
    return namesOf(rows).sort();
  }
}
