import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { ColumnStatement, IWhereBuilder, Orm, RawQuery, SelectQueryBuilder } from '@spinajs/orm';

import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

function sqb() {
  const connection = DI.get(Orm)!.Connections.get('sqlite')!;
  return connection.Container.resolve(SelectQueryBuilder, [connection]);
}

function isRoot<T>(this: IWhereBuilder<T>) {
  this.whereNull('parent_id');
}

const recursive = () => sqb().withRecursive('parent_id', 'id').from('roles');

const CTE_JOIN = 'INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`id` ) SELECT * FROM recursive_cte';

describe('recursive CTE column list', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('names an aliased column by its alias', () => {
    const result = recursive().columns(['id', 'parent_id']).select('slug', 'nm').toDB();

    expect(result.expression).to.equal(
      'WITH RECURSIVE recursive_cte(`id`,`parent_id`,`nm`) AS ( SELECT `id`,`parent_id`,`slug` as `nm` FROM `roles` UNION ALL SELECT `$recursive$`.`id`,`$recursive$`.`parent_id`,`$recursive$`.`slug` as `nm` FROM `roles` as `$recursive$` ' + CTE_JOIN,
    );
  });

  it('names a column and its alias apart', () => {
    const result = recursive().columns(['id', 'parent_id', 'slug']).select('slug', 'nm').toDB();

    expect(result.expression).to.match(/^WITH RECURSIVE recursive_cte\(`id`,`parent_id`,`slug`,`nm`\) AS \(/);
  });

  it('names a selectCondition() column by its alias', () => {
    const result = recursive().columns(['id', 'parent_id']).selectCondition('isRoot', isRoot).toDB();

    expect(result.expression).to.match(/^WITH RECURSIVE recursive_cte\(`id`,`parent_id`,`isRoot`\) AS \( SELECT `id`,`parent_id`,CASE WHEN `parent_id` IS NULL THEN 1 ELSE 0 END AS `isRoot` FROM `roles` UNION ALL /);
  });

  it('writes no column list with a raw select column', () => {
    const result = recursive().columns(['id', 'parent_id']).select(new RawQuery('UPPER(slug) as up')).toDB();

    expect(result.expression).to.match(/^WITH RECURSIVE recursive_cte AS \( SELECT `id`,`parent_id`,UPPER\(slug\) as up FROM `roles` UNION ALL /);
  });

  it('writes no column list when a selected column is a RawQuery', () => {
    const query = recursive().columns(['id', 'parent_id']);
    query.getColumns().push(DI.get(Orm)!.Connections.get('sqlite')!.Container.resolve(ColumnStatement, [new RawQuery('UPPER(slug)'), 'up', '', null]));

    expect(query.toDB().expression).to.match(/^WITH RECURSIVE recursive_cte AS \( SELECT /);
  });

  it('still writes no column list for select(*) with a selectCondition() column', () => {
    const result = recursive().select('*').selectCondition('isRoot', isRoot).toDB();

    expect(result.expression).to.match(/^WITH RECURSIVE recursive_cte AS \( SELECT \*,CASE WHEN `parent_id` IS NULL THEN 1 ELSE 0 END AS `isRoot` FROM `roles` UNION ALL /);
  });
});
