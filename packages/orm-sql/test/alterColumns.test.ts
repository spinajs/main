import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { AlterTableQueryBuilder, ColumnAlterationType, Orm } from '@spinajs/orm';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

describe('column methods of alterTable()', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => DI.clearCache());

  it('adds set() and uuid() columns, as createTable() does', () => {
    const connection = DI.get(Orm)?.Connections.get('sqlite');
    if (!connection) throw new Error('the sqlite connection is not booted');
    const table = connection.Container.resolve(AlterTableQueryBuilder, [connection, 'orders']);

    table.set('Flags', ['a', 'b']).notNull();
    table.uuid('Token').modify();

    expect(table.Columns.map((c) => c.AlterType)).to.deep.equal([ColumnAlterationType.Add, ColumnAlterationType.Modify]);
    expect(table.toDB().map((o) => o.expression?.trim())).to.deep.equal(["ALTER TABLE `orders` ADD `Flags` SET('a','b') NOT NULL", 'ALTER TABLE `orders` MODIFY `Token` BINARY(16)']);
  });
});
