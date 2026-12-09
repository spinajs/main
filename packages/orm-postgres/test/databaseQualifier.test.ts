import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import type { ICompilerOutput, OrmDriver } from '@spinajs/orm';

import { ConnectionConf, FakePostgresDriver } from './fixture.js';
import { ExistsItem } from './models/exists.js';

function connection(): OrmDriver {
  return DI.get(Orm)!.Connections.get('postgres')!;
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return (Array.isArray(out) ? out[0] : out).expression ?? '';
}

// The fixture's connection names its database `test`; a model query names it on every statement.
describe('postgres .database() of another database', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakePostgresDriver).as('postgres');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('refuses a select, an insert, an update and a delete that name another database', () => {
    const d = connection();

    expect(() => d.select().from('users').database('other').toDB()).to.throw(NotSupported, ".database('other')");
    expect(() => d.insert().into('users').database('other').values({ id: 1 }).toDB()).to.throw(NotSupported, ".database('other')");
    expect(() => d.insert().into('users', 'archive').values({ id: 1 }).toDB()).to.throw(NotSupported, ".database('archive')");
    expect(() => d.update().in('users').database('other').update({ email: 'x' }).where('id', 1).toDB()).to.throw(NotSupported, ".database('other')");
    expect(() => d.del().from('users').database('other').where('id', 1).toDB()).to.throw(NotSupported, ".database('other')");
  });

  it('refuses another database on a sub-select and on the FROM of a joining select', () => {
    const d = connection();

    expect(() => d.select().from('users').whereIn('id', d.select().from('users').database('other').columns(['id'])).toDB()).to.throw(NotSupported, ".database('other')");
    expect(() => d.select().from('users').database('other').leftJoin({ joinTable: 'notes', sourceTablePrimaryKey: 'id', joinTableForeignKey: 'user_id', joinTableDriver: d }).toDB()).to.throw(NotSupported, ".database('other')");
  });

  it('refuses another database on a DDL statement', () => {
    const d = connection();

    expect(() => d.schema().dropTable('users', 'other').toDB()).to.throw(NotSupported, ".database('other')");
    expect(() =>
      d
        .schema()
        .createTable('t', (t) => {
          t.database('other');
          t.int('id');
        })
        .toDB(),
    ).to.throw(NotSupported, ".database('other')");
    expect(() => d.truncate('users').database('other').toDB()).to.throw(NotSupported, ".database('other')");
  });

  it('refuses a name with a quote, a dot or a semicolon, and never writes it into the SQL', () => {
    const d = connection();

    for (const name of ['ot"her', 'other.users', 'x; DROP TABLE users']) {
      expect(() => d.select().from('users').database(name).toDB(), name).to.throw(NotSupported);
    }
  });

  it("compiles the connection's own database unqualified, for a builder and for a model query", () => {
    const d = connection();

    expect(sql(d.select().from('users').database('test'))).to.equal('SELECT * FROM "users"');
    expect(sql(d.insert().into('users', 'test').values({ id: 1 }))).to.equal('INSERT INTO "users" ("id") VALUES (?)');
    expect(sql(d.select().from('users'))).to.equal('SELECT * FROM "users"');
    expect(ExistsItem.query().Database).to.equal('test');
    expect(sql(ExistsItem.query().where('id', 1))).to.equal('SELECT * FROM "model" WHERE "id" = ?');
  });
});
