import 'mocha';
import { expect } from 'chai';
import { randomBytes, randomUUID } from 'node:crypto';

import { LiteralQuoter, QueryContext } from '@spinajs/orm';

import { bootPostgres, PgTestDb, requirePostgres } from './support.js';

const TABLE = 'pg_array_literal';

// Above SqlInStatement.listThreshold, where the IN statement binds one array and a view or policy body inlines it.
const LONG = 1500;

const inside = [randomUUID(), randomUUID(), randomUUID()];
const outside = [randomUUID(), randomUUID()];
const ids = [...inside, ...Array.from({ length: LONG }, () => randomUUID())];

const odd = [`it's`, 'a"b', 'a\\b', 'a,b', ' {x} ', '', 'NULL'];
const names = [...odd, ...Array.from({ length: LONG }, (_, i) => `filler ${i}`)];
const kinds = Array.from({ length: LONG }, (_, i) => (i % 2 === 0 ? 'red' : 'green'));

describe('postgres long lists inlined as array literals (integration)', function () {
  this.timeout(120000);

  let pgdb: PgTestDb | undefined;
  const role = `orm_array_reader_${randomBytes(4).toString('hex')}`;

  const rows = async (sql: string): Promise<Record<string, unknown>[]> => (await pgdb!.driver.executeOnDb(sql, [], QueryContext.Select)) as Record<string, unknown>[];
  const ddl = async (sql: string): Promise<void> => {
    await pgdb!.driver.executeOnDb(sql, [], QueryContext.Schema);
  };

  before(async function () {
    await requirePostgres(this);
    pgdb = await bootPostgres('array_literal');
    await ddl(`CREATE TYPE pg_array_kind AS ENUM ('red', 'green', 'blue')`);
    await ddl(`CREATE TABLE ${TABLE} ("Id" uuid PRIMARY KEY, "Name" text NOT NULL, "Kind" pg_array_kind NOT NULL)`);
    await pgdb.driver
      .insert()
      .into(TABLE)
      .values([
        { Id: inside[0], Name: odd[0], Kind: 'red' },
        { Id: inside[1], Name: odd[1], Kind: 'green' },
        { Id: inside[2], Name: 'not listed', Kind: 'blue' },
        { Id: outside[0], Name: odd[2], Kind: 'blue' },
        { Id: outside[1], Name: 'not listed either', Kind: 'blue' },
      ]);
  });

  after(async () => {
    if (pgdb) {
      try {
        await ddl(`DROP OWNED BY ${role}`).catch(() => undefined);
        await ddl(`DROP ROLE IF EXISTS ${role}`);
      } finally {
        await pgdb.dispose();
      }
    }
  });

  it('reads every element back as written: quotes, backslash, array syntax, empty and NULL', async () => {
    const values = [...odd, null];
    const literal = pgdb!.driver.Container.resolve<LiteralQuoter>(LiteralQuoter).quote(values);

    const [row] = await rows(`SELECT ${literal}::text[] AS v`);

    expect(row.v).to.deep.eq(values);
  });

  it('runs a view body whose uuid list takes its element type from the column', async () => {
    const view = pgdb!.driver.schema().createView('pg_array_uuid_view', (v) => {
      v.as((select) => {
        select.from(TABLE).whereIn('Id', ids);
      });
    });
    expect(view.toDB().expression).to.include('"Id" = ANY(');

    await view;

    const found = await rows('SELECT "Id" FROM pg_array_uuid_view');
    expect(found.map((r) => r.Id).sort()).to.deep.eq([...inside].sort());
  });

  it('runs a view body whose text list matches its odd elements exactly', async () => {
    await pgdb!.driver.schema().createView('pg_array_text_view', (v) => {
      v.as((select) => {
        select.from(TABLE).whereIn('Name', names);
      });
    });

    const found = await rows('SELECT "Name" FROM pg_array_text_view');
    expect(found.map((r) => r.Name).sort()).to.deep.eq([odd[0], odd[1], odd[2]].sort());
  });

  it('runs a view body whose enum list takes its element type from the column', async () => {
    const view = pgdb!.driver.schema().createView('pg_array_enum_view', (v) => {
      v.as((select) => {
        select.from(TABLE).whereIn('Kind', kinds);
      });
    });
    expect(view.toDB().expression).to.include(`"Kind" = ANY('{"red","green",`);

    await view;

    const found = await rows('SELECT "Id" FROM pg_array_enum_view');
    expect(found.map((r) => r.Id).sort()).to.deep.eq([inside[0], inside[1]].sort());
  });

  it('creates a policy over a uuid and a text list and filters the rows by it', async () => {
    await pgdb!.driver.schema().createPolicy('pg_array_read', TABLE, (p) => {
      p.for('SELECT').whereIn('Id', ids).whereIn('Name', names);
    });
    await ddl(`ALTER TABLE ${TABLE} ENABLE ROW LEVEL SECURITY`);
    await ddl(`CREATE ROLE ${role} NOLOGIN`);
    await ddl(`GRANT SELECT ON ${TABLE} TO ${role}`);

    const seen = await pgdb!.driver.transaction(async () => {
      await ddl(`SET LOCAL ROLE ${role}`);
      return rows(`SELECT "Id" FROM ${TABLE}`);
    });

    expect(seen.map((r) => r.Id).sort()).to.deep.eq([inside[0], inside[1]].sort());
  });
});
