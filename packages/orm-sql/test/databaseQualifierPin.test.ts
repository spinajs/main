import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Orm } from '@spinajs/orm';
import type { ICompilerOutput, OrmDriver } from '@spinajs/orm';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function connection(): OrmDriver {
  return DI.get(Orm)!.Connections.get('sqlite')!;
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string | null {
  const out = query.toDB();
  return (Array.isArray(out) ? out[0] : out).expression;
}

// PostgreSQL refuses .database() of another database; the shared compiler (MySQL, SQLite) still qualifies with it.
describe('.database() in the shared compiler', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('qualifies the table of a select, an insert, an update, a delete and a sub-select', () => {
    const d = connection();

    expect(sql(d.select().from('users').database('other'))).to.equal('SELECT * FROM `other`.`users`');
    expect(sql(d.insert().into('users').database('other').values({ id: 1 }))).to.equal('INSERT INTO `other`.`users` (`id`) VALUES (?)');
    expect(sql(d.update().in('users').database('other').update({ email: 'x' }).where('id', 1))).to.equal('UPDATE `other`.`users` SET `email` = ? WHERE `id` = ?');
    expect(sql(d.del().from('users').database('other').where('id', 1))).to.equal('DELETE FROM `other`.`users` WHERE `id` = ?');
    expect(sql(d.select().from('users').whereIn('id', d.select().from('users').database('other').columns(['id'])))).to.equal('SELECT * FROM `users` WHERE `id` IN ( SELECT `id` FROM `other`.`users` )');
  });
});
