import 'mocha';
import { expect } from 'chai';
// Registers the concrete logger, as every suite in this package does.
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Orm } from '@spinajs/orm';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function connection(): FakeSqliteDriver {
  return DI.get(Orm)!.Connections.get('sqlite') as FakeSqliteDriver;
}

describe('update with a value that is a list', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => DI.clearCache());

  for (const list of [['a', 'b'], ['a'], []]) {
    it(`binds a list of ${list.length} as one value, as an insert does`, () => {
      expect(connection().update().in('t').update({ tags: list, name: 'n' }).where('id', 1).toDB()).to.deep.eq({
        expression: 'UPDATE `t` SET `tags` = ?,`name` = ? WHERE `id` = ?',
        bindings: [list, 'n', 1],
      });
      expect(connection().insert().into('t').values({ tags: list }).toDB()).to.have.deep.property('bindings', [list]);
    });
  }
});
