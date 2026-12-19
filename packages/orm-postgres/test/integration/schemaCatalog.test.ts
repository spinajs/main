import 'mocha';
import { expect } from 'chai';
import { QueryContext } from '@spinajs/orm';
import { bootPostgres, PgTestDb, requirePostgres } from './support.js';

const SCHEMA = 'catalog_s';

describe('postgres schemaExists() and tablesIn() (integration)', function () {
  this.timeout(60000);

  let pgdb: PgTestDb | undefined;
  const run = (sql: string) => pgdb!.driver.executeOnDb(sql, [], QueryContext.Schema);

  before(async function () {
    await requirePostgres(this);
    pgdb = await bootPostgres('schema_catalog');
    await run(`CREATE SCHEMA ${SCHEMA}`);
    await run(`CREATE TABLE ${SCHEMA}.catalog_t (id serial PRIMARY KEY, name text)`);
    await run(`CREATE INDEX catalog_t_name_idx ON ${SCHEMA}.catalog_t (name)`);
    await run(`CREATE VIEW ${SCHEMA}.catalog_v AS SELECT id FROM ${SCHEMA}.catalog_t`);
    await run(`CREATE MATERIALIZED VIEW ${SCHEMA}.catalog_m AS SELECT id FROM ${SCHEMA}.catalog_t`);
    await run(`CREATE TABLE ${SCHEMA}.catalog_p (id int) PARTITION BY RANGE (id)`);
    // a wrapper without a handler needs no extension; it cannot read data, but its foreign tables are in pg_class
    await run('CREATE FOREIGN DATA WRAPPER catalog_fdw');
    await run('CREATE SERVER catalog_srv FOREIGN DATA WRAPPER catalog_fdw');
    await run(`CREATE FOREIGN TABLE ${SCHEMA}.catalog_f (id int) SERVER catalog_srv`);
    await run('CREATE TABLE catalog_default_t (id int)');
  });

  after(async () => {
    if (!pgdb) return;
    try {
      await run(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
      await run('DROP FOREIGN DATA WRAPPER IF EXISTS catalog_fdw CASCADE');
      await run('DROP TABLE IF EXISTS catalog_default_t');
    } finally {
      await pgdb.dispose();
    }
  });

  it('finds an existing schema', async () => {
    expect(await pgdb!.driver.schema().schemaExists(SCHEMA)).to.equal(true);
    expect(await pgdb!.driver.schema().schemaExists('public')).to.equal(true);
  });

  it('does not find an unknown schema', async () => {
    expect(await pgdb!.driver.schema().schemaExists('no_such_schema')).to.equal(false);
  });

  it('lists the tables, partitioned tables, foreign tables, views and materialized views of a schema, without its indexes and sequences', async () => {
    expect([...(await pgdb!.driver.schema().tablesIn(SCHEMA))].sort()).to.deep.equal(['catalog_f', 'catalog_m', 'catalog_p', 'catalog_t', 'catalog_v']);
  });

  it('lists the default schema without a schema', async () => {
    const tables = await pgdb!.driver.schema().tablesIn();
    expect(tables.has('catalog_default_t')).to.equal(true);
    expect(tables.has('catalog_t')).to.equal(false);
  });

  it('lists nothing for an unknown schema', async () => {
    expect((await pgdb!.driver.schema().tablesIn('no_such_schema')).size).to.equal(0);
  });

  it('reads the tables in one statement', async () => {
    const driver = pgdb!.driver;
    const statements: string[] = [];
    const executeOnDb = driver.executeOnDb.bind(driver);
    driver.executeOnDb = (stmt: string, params: unknown[], context: QueryContext) => {
      statements.push(stmt);
      return executeOnDb(stmt, params, context);
    };

    try {
      await driver.schema().tablesIn(SCHEMA);
    } finally {
      driver.executeOnDb = executeOnDb;
    }

    expect(statements).to.have.length(1);
  });
});

describe('postgres tablesIn() of a search path whose first schema does not exist (integration)', function () {
  this.timeout(60000);

  let pgdb: PgTestDb | undefined;

  before(async function () {
    await requirePostgres(this);
    pgdb = await bootPostgres('schema_catalog_path', { Schema: ['missing', 'public'] });
    await pgdb.driver.executeOnDb('CREATE TABLE public.catalog_path_t (id int)', [], QueryContext.Schema);
  });

  after(async () => {
    if (!pgdb) return;
    try {
      await pgdb.driver.executeOnDb('DROP TABLE IF EXISTS public.catalog_path_t', [], QueryContext.Schema);
    } finally {
      await pgdb.dispose();
    }
  });

  it('lists the tables of current_schema(), the first schema of the path that exists', async () => {
    expect([...(await pgdb!.driver.schema().tablesIn())]).to.deep.equal(['catalog_path_t']);
  });
});
