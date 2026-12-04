import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm, SelectQueryBuilder } from '@spinajs/orm';

import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function sqb() {
  const connection = DI.get(Orm)!.Connections.get('sqlite')!;
  return connection.Container.resolve(SelectQueryBuilder, [connection]);
}

describe('setAlias() of a query with nested conditions', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('re-aliases a selectCondition() column and a where group', () => {
    const result = sqb()
      .from('roles', 'c')
      .columns(['id'])
      .selectCondition('isRoot', function () {
        this.whereNull('parent_id').where(function () {
          this.whereIn('slug', ['root']);
        });
      })
      .where(function () {
        this.where('id', 1).orWhere('id', 2);
      })
      .setAlias('x')
      .toDB();

    expect(result.expression).to.equal(
      'SELECT `x`.`id`,CASE WHEN `x`.`parent_id` IS NULL AND ( `x`.`slug` IN (?) ) THEN 1 ELSE 0 END AS `isRoot` FROM `roles` as `x` WHERE ( `x`.`id` = ? OR `x`.`id` = ? )',
    );
  });
});
