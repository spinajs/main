import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { QueryContext } from '@spinajs/orm';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';

import { SchemaTenantProvisioner } from '../../src/index.js';
import { migrateTenantSchema } from '../../src/lifecycle/placement.js';
import { bootPgSchemaApp, requirePostgres } from './support/pg.js';
import type { PgSchemaApp } from './support/pg.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class QuickLock extends SchemaTenantProvisioner {
  protected override readonly lockTimeoutMs = 500;
}

const T1 = '0123456789abcdef0123456789abcdef';

interface Dependent {
  readonly kind: string;
  readonly create: readonly string[];
  /** Answers `[{ n: 1 }]` while the shared object exists. */
  readonly exists: string;
  readonly remove: string;
  /** A word of its `pg_describe_object` text. */
  readonly named: string;
}

// One per kind of object outside the tenant schema that DROP SCHEMA ... CASCADE would take with it.
const DEPENDENTS: readonly Dependent[] = [
  { kind: 'a view of the shared schema', create: ['CREATE VIEW public.acme_report AS SELECT title FROM t_acme.lcp_document'], exists: `SELECT count(*)::int AS n FROM pg_class WHERE relname = 'acme_report' AND relnamespace = 'public'::regnamespace`, remove: 'DROP VIEW IF EXISTS public.acme_report', named: 'acme_report' },
  { kind: 'a materialized view', create: ['CREATE MATERIALIZED VIEW public.acme_totals AS SELECT count(*) AS n FROM t_acme.lcp_document'], exists: `SELECT count(*)::int AS n FROM pg_class WHERE relname = 'acme_totals' AND relnamespace = 'public'::regnamespace`, remove: 'DROP MATERIALIZED VIEW IF EXISTS public.acme_totals', named: 'acme_totals' },
  { kind: 'a foreign key of a shared table', create: ['CREATE TABLE public.acme_ledger (doc int REFERENCES t_acme.lcp_document ("Id"))'], exists: `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'public.acme_ledger'::regclass AND contype = 'f'`, remove: 'DROP TABLE IF EXISTS public.acme_ledger', named: 'acme_ledger' },
  { kind: 'a shared column typed with a type of the schema', create: [`CREATE TYPE t_acme.grade AS ENUM ('a', 'b')`, 'CREATE TABLE public.acme_scores (g t_acme.grade)'], exists: `SELECT count(*)::int AS n FROM pg_attribute WHERE attrelid = 'public.acme_scores'::regclass AND attname = 'g' AND NOT attisdropped`, remove: 'DROP TABLE IF EXISTS public.acme_scores', named: 'acme_scores' },
  { kind: 'a trigger of a shared table that calls a function of the schema', create: ['CREATE FUNCTION t_acme.stamp() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$', 'CREATE TABLE public.acme_audit (id int)', 'CREATE TRIGGER acme_audit_stamp BEFORE INSERT ON public.acme_audit FOR EACH ROW EXECUTE FUNCTION t_acme.stamp()'], exists: `SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'acme_audit_stamp'`, remove: 'DROP TABLE IF EXISTS public.acme_audit', named: 'acme_audit_stamp' },
  { kind: 'a default of a shared column that calls a function of the schema', create: [`CREATE FUNCTION t_acme.next_code() RETURNS int LANGUAGE sql AS 'SELECT 1'`, 'CREATE TABLE public.acme_codes (c int DEFAULT t_acme.next_code())'], exists: `SELECT count(*)::int AS n FROM pg_attrdef WHERE adrelid = 'public.acme_codes'::regclass`, remove: 'DROP TABLE IF EXISTS public.acme_codes', named: 'acme_codes' },
  // The server runs as `postgres`, a superuser, which CREATE OPERATOR CLASS and ALTER EXTENSION ... ADD need
  { kind: 'a shared column with a collation of the schema', create: ['CREATE COLLATION t_acme.c_copy FROM "C"', 'CREATE TABLE public.acme_tags (t text COLLATE t_acme.c_copy)'], exists: `SELECT count(*)::int AS n FROM pg_attribute WHERE attrelid = 'public.acme_tags'::regclass AND attname = 't' AND NOT attisdropped`, remove: 'DROP TABLE IF EXISTS public.acme_tags', named: 'acme_tags' },
  { kind: 'a shared index with an operator class of the schema', create: ['CREATE OPERATOR CLASS t_acme.int4_copy FOR TYPE int4 USING btree AS OPERATOR 1 <, OPERATOR 2 <=, OPERATOR 3 =, OPERATOR 4 >=, OPERATOR 5 >, FUNCTION 1 btint4cmp(int4, int4)', 'CREATE TABLE public.acme_nums (n int)', 'CREATE INDEX acme_nums_n ON public.acme_nums (n t_acme.int4_copy)'], exists: `SELECT count(*)::int AS n FROM pg_class WHERE relname = 'acme_nums_n'`, remove: 'DROP TABLE IF EXISTS public.acme_nums', named: 'acme_nums_n' },
  { kind: 'a shared index on a function of the schema', create: [`CREATE FUNCTION t_acme.norm(text) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT lower($1)'`, 'CREATE TABLE public.acme_names (n text)', 'CREATE INDEX acme_names_norm ON public.acme_names (t_acme.norm(n))'], exists: `SELECT count(*)::int AS n FROM pg_class WHERE relname = 'acme_names_norm'`, remove: 'DROP TABLE IF EXISTS public.acme_names', named: 'acme_names_norm' },
  { kind: 'a row level security policy of a shared table that reads a tenant table', create: ['CREATE TABLE public.acme_secrets (id int)', 'ALTER TABLE public.acme_secrets ENABLE ROW LEVEL SECURITY', 'CREATE POLICY acme_only ON public.acme_secrets USING (EXISTS (SELECT 1 FROM t_acme.lcp_document))'], exists: `SELECT count(*)::int AS n FROM pg_policy WHERE polname = 'acme_only'`, remove: 'DROP TABLE IF EXISTS public.acme_secrets', named: 'acme_only' },
  { kind: "a view in another tenant's schema", create: ['CREATE SCHEMA t_beta', 'CREATE VIEW t_beta.acme_copy AS SELECT title FROM t_acme.lcp_document'], exists: `SELECT count(*)::int AS n FROM pg_class WHERE relname = 'acme_copy' AND relnamespace = 't_beta'::regnamespace`, remove: 'DROP SCHEMA IF EXISTS t_beta CASCADE', named: 'acme_copy' },
  { kind: 'an extension installed into the schema', create: ['CREATE EXTENSION pg_trgm SCHEMA t_acme'], exists: `SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'pg_trgm'`, remove: 'DROP EXTENSION IF EXISTS pg_trgm', named: 'pg_trgm' },
  { kind: 'a shared extension that holds an object of the schema', create: ['CREATE EXTENSION citext SCHEMA public', `CREATE FUNCTION t_acme.helper() RETURNS int LANGUAGE sql AS 'SELECT 1'`, 'ALTER EXTENSION citext ADD FUNCTION t_acme.helper()'], exists: `SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'citext'`, remove: 'DROP EXTENSION IF EXISTS citext', named: 'citext' },
  { kind: 'a partition of a shared table', create: ['CREATE TABLE public.acme_parts (id int) PARTITION BY LIST (id)', 'CREATE TABLE t_acme.part_one PARTITION OF public.acme_parts FOR VALUES IN (1)'], exists: `SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'public.acme_parts'::regclass`, remove: 'DROP TABLE IF EXISTS public.acme_parts', named: 'part_one' },
];

describe('dropping a tenant schema on PostgreSQL: what depends on it from outside (READ-H2-1)', function () {
  this.timeout(120_000);
  const provisioner = new SchemaTenantProvisioner();
  let pg: PgSchemaApp;
  const sql = (text: string, context = QueryContext.Schema): Promise<unknown> => pg.base.executeOnDb(text, [], context);

  before(async function () {
    await requirePostgres(this);
    pg = await bootPgSchemaApp();
  });

  after(async () => {
    await pg?.dispose();
  });

  beforeEach(async () => {
    await provisioner.create(pg.base, 't_acme', 'acme', T1);
    await migrateTenantSchema(pg.orm, 't_acme');
    await sql(`INSERT INTO t_acme.lcp_document ("Id", title) VALUES (1, 'acme contract')`, QueryContext.Insert);
  });

  afterEach(async () => {
    for (const dependent of DEPENDENTS) await sql(dependent.remove);
    await sql('DROP TABLE IF EXISTS public.acme_docs');
    await sql('DROP SCHEMA IF EXISTS t_acme CASCADE');
  });

  for (const dependent of DEPENDENTS) {
    it(`drops nothing while ${dependent.kind} depends on the schema, and names it`, async () => {
      for (const statement of dependent.create) await sql(statement);

      const result = await provisioner.drop(pg.base, 't_acme', 'acme', T1);
      expect(result.status).to.eq('blocked');
      expect(result.status === 'blocked' ? result.dependents.join('\n') : '').to.include(dependent.named);
      expect(await sql(dependent.exists, QueryContext.Select)).to.deep.eq([{ n: 1 }]);
      expect(await provisioner.owner(pg.base, 't_acme')).to.deep.eq({ tenant: 'acme', token: T1, deleted: false });
      expect(await sql('SELECT title FROM t_acme.lcp_document', QueryContext.Select)).to.deep.eq([{ title: 'acme contract' }]);
    });
  }

  it('names every dependent at once, and drops the schema once the operator removed them', async () => {
    for (const dependent of DEPENDENTS) for (const statement of dependent.create) await sql(statement);
    const result = await provisioner.drop(pg.base, 't_acme', 'acme', T1);
    const named = result.status === 'blocked' ? result.dependents.join('\n') : '';
    for (const dependent of DEPENDENTS) expect(named).to.include(dependent.named);

    for (const dependent of DEPENDENTS) await sql(dependent.remove);
    expect(await provisioner.drop(pg.base, 't_acme', 'acme', T1)).to.deep.eq({ status: 'dropped' });
    await expect(sql('SELECT * FROM t_acme.lcp_document', QueryContext.Select)).to.be.rejectedWith(Error, 'tenant acme was deleted');
  });

  // No list of kinds names text search objects; a query that reads a list of kinds misses this one.
  it('finds a dependent of a kind no list names: a shared index over a text search configuration of the schema', async () => {
    await sql('CREATE TEXT SEARCH CONFIGURATION t_acme.fts (COPY = pg_catalog.simple)');
    await sql('CREATE TABLE public.acme_docs (body text)');
    await sql(`CREATE INDEX acme_docs_fts ON public.acme_docs USING gin (to_tsvector('t_acme.fts'::regconfig, body))`);

    const result = await provisioner.drop(pg.base, 't_acme', 'acme', T1);
    expect(result.status).to.eq('blocked');
    expect(result.status === 'blocked' ? result.dependents.join('\n') : '').to.include('acme_docs_fts');
    expect(await sql(`SELECT count(*)::int AS n FROM pg_class WHERE relname = 'acme_docs_fts'`, QueryContext.Select)).to.deep.eq([{ n: 1 }]);
  });

  it('drops a schema whose own objects of every kind depend only on each other: they go with it', async () => {
    for (const statement of [
      'CREATE COLLATION t_acme.c_in FROM "C"',
      'CREATE TABLE t_acme.tags (t text COLLATE t_acme.c_in, n int)',
      'CREATE OPERATOR CLASS t_acme.int4_in FOR TYPE int4 USING btree AS OPERATOR 1 <, OPERATOR 2 <=, OPERATOR 3 =, OPERATOR 4 >=, OPERATOR 5 >, FUNCTION 1 btint4cmp(int4, int4)',
      'CREATE INDEX tags_n ON t_acme.tags (n t_acme.int4_in)',
      `CREATE FUNCTION t_acme.same(int, int) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT $1 = $2'`,
      'CREATE OPERATOR t_acme.=== (LEFTARG = int, RIGHTARG = int, FUNCTION = t_acme.same)',
      'CREATE VIEW t_acme.same_tags AS SELECT n FROM t_acme.tags WHERE n OPERATOR(t_acme.===) 1',
      'CREATE TEXT SEARCH DICTIONARY t_acme.dict_in (TEMPLATE = pg_catalog.simple)',
      'CREATE TEXT SEARCH CONFIGURATION t_acme.fts_in (COPY = pg_catalog.simple)',
      'ALTER TEXT SEARCH CONFIGURATION t_acme.fts_in ALTER MAPPING FOR asciiword WITH t_acme.dict_in',
      `CREATE INDEX document_fts ON t_acme.lcp_document USING gin (to_tsvector('t_acme.fts_in'::regconfig, title))`,
      `CREATE CONVERSION t_acme.latin1_in FOR 'LATIN1' TO 'UTF8' FROM iso8859_1_to_utf8`,
      'CREATE DOMAIN t_acme.positive AS int CHECK (VALUE > 0)',
      'CREATE STATISTICS t_acme.document_stats ON "Id", title FROM t_acme.lcp_document',
      'CREATE SEQUENCE t_acme.document_seq OWNED BY t_acme.lcp_document."Id"',
      'CREATE FUNCTION t_acme.touch() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$',
      'CREATE TRIGGER document_touch BEFORE UPDATE ON t_acme.lcp_document FOR EACH ROW EXECUTE FUNCTION t_acme.touch()',
      'CREATE CONSTRAINT TRIGGER document_check AFTER INSERT ON t_acme.lcp_document DEFERRABLE FOR EACH ROW EXECUTE FUNCTION t_acme.touch()',
      'ALTER TABLE t_acme.lcp_document ENABLE ROW LEVEL SECURITY',
      'CREATE POLICY own_rows ON t_acme.lcp_document USING (true)',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA t_acme GRANT SELECT ON TABLES TO PUBLIC',
    ]) {
      await sql(statement);
    }

    expect(await provisioner.drop(pg.base, 't_acme', 'acme', T1)).to.deep.eq({ status: 'dropped' });
    await expect(sql('SELECT * FROM t_acme.tags', QueryContext.Select)).to.be.rejectedWith(Error, 'tenant acme was deleted');
  });

  it('answers busy and drops nothing while another backend holds a table of the schema past the lock timeout (READ-H3-4)', async () => {
    pg.orm.addConnection('holder', { ...pg.base.Options, Name: 'holder', DefaultConnection: false, Replicas: undefined, Options: { Schema: ['t_acme', 'public'] } });
    const holder = pg.orm.Connections.get('holder');
    if (!(holder instanceof PostgresOrmDriver)) throw new Error('no holder connection');
    try {
      await holder.transaction(async () => {
        await holder.executeOnDb('SELECT count(*) FROM t_acme.lcp_document', [], QueryContext.Select);
        expect(await new QuickLock().drop(pg.base, 't_acme', 'acme', T1)).to.deep.eq({ status: 'busy' });
      });
      expect(await provisioner.owner(pg.base, 't_acme')).to.deep.eq({ tenant: 'acme', token: T1, deleted: false });
      expect(await sql('SELECT title FROM t_acme.lcp_document', QueryContext.Select)).to.deep.eq([{ title: 'acme contract' }]);
      expect(await new QuickLock().drop(pg.base, 't_acme', 'acme', T1)).to.deep.eq({ status: 'dropped' });
    } finally {
      await pg.orm.removeConnection('holder');
    }
  });

  // LOCK TABLE cannot take a sequence, so this holder passes the LOCK and makes the DROP itself wait.
  it('answers busy and drops nothing while another backend holds only a sequence of the schema (READ-H4-4)', async () => {
    await sql('CREATE SEQUENCE t_acme.counter');
    pg.orm.addConnection('holder', { ...pg.base.Options, Name: 'holder', DefaultConnection: false, Replicas: undefined, Options: { Schema: ['t_acme', 'public'] } });
    const holder = pg.orm.Connections.get('holder');
    if (!(holder instanceof PostgresOrmDriver)) throw new Error('no holder connection');
    try {
      await holder.transaction(async () => {
        await holder.executeOnDb(`SELECT nextval('t_acme.counter')`, [], QueryContext.Select);
        expect(await new QuickLock().drop(pg.base, 't_acme', 'acme', T1)).to.deep.eq({ status: 'busy' });
      });
      expect(await provisioner.owner(pg.base, 't_acme')).to.deep.eq({ tenant: 'acme', token: T1, deleted: false });
      expect(await sql('SELECT title FROM t_acme.lcp_document', QueryContext.Select)).to.deep.eq([{ title: 'acme contract' }]);
    } finally {
      await pg.orm.removeConnection('holder');
    }
  });

  // The cost shape without a timing: one catalog statement per drop, whatever the schema holds.
  it('reads the dependents in one statement per drop, however many relations the schema holds', async () => {
    for (let table = 1; table <= 50; table++) {
      await sql(`CREATE TABLE t_acme.extra_${table} (id serial PRIMARY KEY, doc int REFERENCES t_acme.lcp_document ("Id"))`);
    }
    const issued: string[] = [];
    const execute = pg.base.executeOnDb.bind(pg.base);
    pg.base.executeOnDb = (stmt, params, context) => {
      issued.push(stmt);
      return execute(stmt, params, context);
    };
    try {
      expect(await provisioner.drop(pg.base, 't_acme', 'acme', T1)).to.deep.eq({ status: 'dropped' });
    } finally {
      pg.base.executeOnDb = execute;
    }
    expect(issued.filter((statement) => statement.includes('pg_depend'))).to.have.length(1);
  });
});
