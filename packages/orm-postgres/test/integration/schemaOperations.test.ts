import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { QueryContext } from '@spinajs/orm';
import type { ISchemaDrop, OrmDriver } from '@spinajs/orm';

import { PostgresOrmDriver, PostgresSchemaOperations } from '../../src/index.js';
import { openSuite } from './harness.js';
import type { IPgSuite } from './harness.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const OPS = `tl02b3_${process.pid}_ops`;
const OTHER = `tl02b3_${process.pid}_other`;
const BARE = `tl02b3_${process.pid}_bare`;

/** Throws after the tombstone was written, inside the drop's transaction. */
class FailsAfterTombstone extends PostgresSchemaOperations {
  protected override async writeTombstone(tx: OrmDriver, schema: string, drop: ISchemaDrop, relations: readonly string[]): Promise<void> {
    await super.writeTombstone(tx, schema, drop, relations);
    throw new Error('failed after the tombstone');
  }
}

/** Reads the locks its own transaction holds on the table `held_outside` once the schema is gone. */
class SeesItsLocks extends PostgresSchemaOperations {
  public modes: string[] = [];

  protected override async writeTombstone(tx: OrmDriver, schema: string, drop: ISchemaDrop, relations: readonly string[]): Promise<void> {
    const rows: unknown = await tx.schema().raw(`SELECT mode FROM pg_locks WHERE relation = to_regclass('${OTHER}.held_outside') AND pid = pg_backend_pid()`);
    this.modes = Array.isArray(rows) ? rows.flatMap((row: unknown) => (row !== null && typeof row === 'object' && 'mode' in row ? [String(row.mode)] : [])) : [];
    await super.writeTombstone(tx, schema, drop, relations);
  }
}

describe('postgres schema operations of the driver (integration)', function () {
  this.timeout(120_000);

  let suite: IPgSuite;
  const sql = (text: string, context = QueryContext.Schema): Promise<unknown> => suite.driver.executeOnDb(text, [], context);
  // A quote and a percent sign: the refusal is a literal, never a format string.
  const drop = (over: Partial<ISchemaDrop> = {}): ISchemaDrop => ({ comment: 'live mark', tombstone: 'dropped mark', refusal: `it's gone: 100% of ${OPS}`, lockTimeoutMs: 30_000, ...over });

  before(async function () {
    suite = await openSuite(this, { name: 'tl02b3' });
  });

  after(async () => {
    await suite?.close();
  });

  beforeEach(async () => {
    await suite.driver.schema().createSchema(OPS, (s) => s.comment('live mark'));
    await sql(`CREATE TABLE ${OPS}.doc (id int PRIMARY KEY, title text)`);
    await sql(`INSERT INTO ${OPS}.doc VALUES (1, 'kept')`, QueryContext.Insert);
    await sql(`CREATE SCHEMA ${OTHER}`);
  });

  afterEach(async () => {
    await sql(`DROP SCHEMA IF EXISTS ${OTHER} CASCADE`);
    await sql(`DROP SCHEMA IF EXISTS ${OPS} CASCADE`);
    await sql(`DROP SCHEMA IF EXISTS ${BARE} CASCADE`);
  });

  it('creates a schema with its comment, reads the comment, and refuses to create it twice', async () => {
    expect(await suite.driver.schema().schemaComment(OPS)).to.equal('live mark');
    expect(await suite.driver.schema().schemaComment(OTHER)).to.equal(null);
    expect(await suite.driver.schema().schemaComment(`tl02b3_${process.pid}_missing`)).to.equal(undefined);
    await expect(suite.driver.schema().createSchema(OPS, (s) => s.comment('second')).execute()).to.be.rejected;
    expect(await suite.driver.schema().schemaComment(OPS)).to.equal('live mark');
  });

  it('creates a schema without a comment', async () => {
    await suite.driver.schema().createSchema(BARE);
    expect(await suite.driver.schema().schemaExists(BARE)).to.equal(true);
    expect(await suite.driver.schema().schemaComment(BARE)).to.equal(null);
    await expect(suite.driver.schema().createSchema(BARE).execute()).to.be.rejected;
  });

  it('refuses a schema name outside a-z, 0-9 and _, a name over 63 bytes and a system or default schema, and accepts a reserved word', () => {
    expect(suite.driver.schema().schemaNameRefusal('t_acme')).to.equal(undefined);
    expect(suite.driver.schema().schemaNameRefusal('_x')).to.equal(undefined);
    expect(suite.driver.schema().schemaNameRefusal('a'.repeat(63))).to.equal(undefined);
    // every statement quotes the name, so a keyword is a name like any other
    expect(suite.driver.schema().schemaNameRefusal('user')).to.equal(undefined);
    for (const name of ['Acme', 'acme-eu', '1acme', '', 'a'.repeat(64), 'caf\u00e9']) {
      expect(suite.driver.schema().schemaNameRefusal(name), name).to.include('at most 63 bytes');
    }
    expect(suite.driver.schema().schemaNameRefusal('pg_acme')).to.include('reserved for system schemas');
    expect(suite.driver.schema().schemaNameRefusal('public')).to.include('PostgreSQL makes itself');
    expect(suite.driver.schema().schemaNameRefusal('information_schema')).to.include('PostgreSQL makes itself');
  });

  it('writes a comment statement that quotes the name and the text', async () => {
    const statement = suite.driver.schema().schemaCommentStatement(OTHER, "it's ours");
    expect(statement).to.equal(`COMMENT ON SCHEMA "${OTHER}" IS 'it''s ours'`);
    await sql(statement);
    expect(await suite.driver.schema().schemaComment(OTHER)).to.equal("it's ours");
  });

  it('drops the schema and leaves a tombstone over every relation it held', async () => {
    await sql(`CREATE VIEW ${OPS}.doc_titles AS SELECT title FROM ${OPS}.doc`);
    await sql(`CREATE SEQUENCE ${OPS}.counter`);

    expect(await suite.driver.schema().dropSchema(OPS, drop())).to.deep.equal({ status: 'dropped' });

    expect(await suite.driver.schema().schemaComment(OPS)).to.equal('dropped mark');
    expect([...(await suite.driver.schema().tablesIn(OPS))].sort()).to.deep.equal(['counter', 'doc', 'doc_titles']);
    for (const relation of ['doc', 'doc_titles']) {
      await expect(sql(`SELECT * FROM ${OPS}.${relation}`, QueryContext.Select)).to.be.rejectedWith(Error, `it's gone: 100% of ${OPS}`);
    }
    await expect(sql(`INSERT INTO ${OPS}.doc VALUES (2, 'new')`, QueryContext.Insert)).to.be.rejected;
    await expect(sql(`SELECT nextval('${OPS}.counter')`, QueryContext.Select)).to.be.rejectedWith(Error, 'counter');
  });

  it('leaves a tombstone a role without privileges cannot fall through to a later schema', async () => {
    const role = `tl02b3_${process.pid}_role`;
    await sql(`DROP ROLE IF EXISTS ${role}`);
    await sql(`CREATE ROLE ${role} NOLOGIN`);
    await sql(`CREATE TABLE ${OTHER}.doc (id int)`);
    await sql(`GRANT USAGE ON SCHEMA ${OTHER} TO ${role}`);
    await sql(`GRANT SELECT ON ${OTHER}.doc TO ${role}`);
    expect(await suite.driver.schema().dropSchema(OPS, drop())).to.deep.equal({ status: 'dropped' });
    try {
      await expect(
        suite.driver.transaction(async (tx) => {
          await tx.schema().raw(`SET LOCAL ROLE ${role}`);
          await tx.schema().raw(`SET LOCAL search_path TO ${OPS}, ${OTHER}`);
          await tx.schema().raw('SELECT id FROM doc');
        }),
      ).to.be.rejected;
    } finally {
      await sql(`DROP OWNED BY ${role}`);
      await sql(`DROP ROLE IF EXISTS ${role}`);
    }
  });

  it('drops nothing while an object outside the schema depends on it, and names the object', async () => {
    await sql(`CREATE VIEW ${OTHER}.doc_report AS SELECT title FROM ${OPS}.doc`);

    const result = await suite.driver.schema().dropSchema(OPS, drop());

    expect(result.status).to.equal('blocked');
    expect(result.status === 'blocked' ? result.dependents.join('\n') : '').to.include('doc_report');
    expect(await sql(`SELECT title FROM ${OTHER}.doc_report`, QueryContext.Select)).to.deep.equal([{ title: 'kept' }]);
    expect(await suite.driver.schema().schemaComment(OPS)).to.equal('live mark');
  });

  it('refuses the drop when the schema carries another comment once its relations are locked', async () => {
    await expect(suite.driver.schema().dropSchema(OPS, drop({ comment: 'another mark' })).execute()).to.be.rejectedWith(InvalidOperation, `the comment of schema ${OPS} changed before it was dropped`);
    expect(await sql(`SELECT title FROM ${OPS}.doc`, QueryContext.Select)).to.deep.equal([{ title: 'kept' }]);
  });

  it('refuses a lock timeout that is not a whole number of milliseconds above 0', async () => {
    for (const lockTimeoutMs of [0, -1, 1.5, Number.NaN]) {
      await expect(suite.driver.schema().dropSchema(OPS, drop({ lockTimeoutMs })).execute()).to.be.rejectedWith(InvalidArgument, 'the lock timeout of a schema drop');
    }
    expect(await suite.driver.schema().schemaComment(OPS)).to.equal('live mark');
  });

  it('drops, writes the tombstone and checks the comment in one transaction: a failure at the end keeps the schema, its data and its comment', async () => {
    await expect(new FailsAfterTombstone(suite.driver).drop(OPS, drop())).to.be.rejectedWith(Error, 'failed after the tombstone');

    expect(await suite.driver.schema().schemaComment(OPS)).to.equal('live mark');
    expect(await sql(`SELECT title FROM ${OPS}.doc`, QueryContext.Select)).to.deep.equal([{ title: 'kept' }]);
  });

  it('locks no table outside the schema that a view of the schema reads', async () => {
    await sql(`CREATE TABLE ${OTHER}.held_outside (id int)`);
    await sql(`CREATE VIEW ${OPS}.outside_ids AS SELECT id FROM ${OTHER}.held_outside`);
    const probe = new SeesItsLocks(suite.driver);

    expect(await probe.drop(OPS, drop())).to.deep.equal({ status: 'dropped' });
    expect(probe.modes).to.not.include('AccessExclusiveLock');
  });

  describe('beside a session that holds a relation of the schema', () => {
    const BUSY = { status: 'busy', hint: 'a session idle in a transaction shows in pg_stat_activity' };

    const holderOf = (): PostgresOrmDriver => {
      suite.orm.addConnection('tl02b3_holder', { ...suite.driver.Options, Name: 'tl02b3_holder', DefaultConnection: false, Replicas: undefined });
      const holder = suite.orm.Connections.get('tl02b3_holder');
      if (!(holder instanceof PostgresOrmDriver)) throw new Error('no holder connection');
      return holder;
    };

    afterEach(async () => {
      if (suite.orm.Connections.has('tl02b3_holder')) await suite.orm.removeConnection('tl02b3_holder');
    });

    it('answers busy and drops nothing while the session holds a table past the lock timeout', async () => {
      const holder = holderOf();
      await holder.transaction(async () => {
        await holder.executeOnDb(`SELECT count(*) FROM ${OPS}.doc`, [], QueryContext.Select);
        expect(await suite.driver.schema().dropSchema(OPS, drop({ lockTimeoutMs: 300 }))).to.deep.equal({ status: 'busy' });
      });

      expect(await suite.driver.schema().schemaComment(OPS)).to.equal('live mark');
      expect(await sql(`SELECT title FROM ${OPS}.doc`, QueryContext.Select)).to.deep.equal([{ title: 'kept' }]);
      expect(await suite.driver.schema().dropSchema(OPS, drop({ lockTimeoutMs: 300 }))).to.deep.equal({ status: 'dropped' });
    });

    // LOCK TABLE cannot take a sequence, so this holder passes the LOCK and makes the DROP itself wait.
    it('answers busy and drops nothing while the session holds only a sequence', async () => {
      await sql(`CREATE SEQUENCE ${OPS}.counter`);
      const holder = holderOf();
      await holder.transaction(async () => {
        await holder.executeOnDb(`SELECT nextval('${OPS}.counter')`, [], QueryContext.Select);
        expect(await suite.driver.schema().dropSchema(OPS, drop({ lockTimeoutMs: 300 }))).to.deep.equal({ status: 'busy' });
      });

      expect(await suite.driver.schema().schemaComment(OPS)).to.equal('live mark');
    });
  });
});
