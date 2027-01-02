/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-floating-promises */
/* eslint-disable prettier/prettier */
import { expect } from 'chai';
import 'mocha';
// Registers the concrete logger. Without it every `@Logger` field resolves the abstract
// `Log` from log-common and the first `Log.trace()` in Orm.resolve() throws.
import '@spinajs/log';
import { SelectQueryBuilder, SchemaQueryBuilder, DeleteQueryBuilder, InsertQueryBuilder, RawQuery, TableQueryBuilder, Orm, IWhereBuilder, Wrapper, IndexQueryBuilder, ReferentialAction, ICompilerOutput, ISelectQueryBuilder, ModelBase, SortOrder, AlterColumnQueryCompiler, JoinStatement, JoinMethod, TextWrapper, extractModelDescriptor, trackRawSql } from '@spinajs/orm';
import { SqlAlterColumnQueryCompiler } from '../src/compilers.js';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ConnectionConf, FakeSqliteDriver } from './fixture.js';
import { RelationModel } from './Models/RelationModel.js';
import * as sinon from 'sinon';
import { RelationModel3 } from './Models/RelationModel3.js';
import { DateTime } from 'luxon';
import { RelationModel2 } from './Models/RelationModel2.js';
import { Model1 } from './Models/Model1.js';
import { QueryRelationModel } from './Models/QueryRelationModel.js';
import { SqlSelectQueryCompiler } from '../src/compilers.js';
import { SqlDatetimeValueConverter } from '../src/converters.js';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';
import { Lazy } from '@spinajs/util';

function sqb() {
  const connection = db()!.Connections.get('sqlite')!;
  return connection.Container.resolve(SelectQueryBuilder, [connection]);
}

function dqb() {
  const connection = db()!.Connections.get('sqlite')!;
  return connection.Container.resolve(DeleteQueryBuilder, [connection]);
}

function iqb() {
  const connection = db()!.Connections.get('sqlite')!;
  return connection.Container.resolve(InsertQueryBuilder, [connection]);
}

function schqb() {
  const connection = db()!.Connections.get('sqlite')!;
  return connection.Container.resolve(SchemaQueryBuilder, [connection]);
}

function inqb() {
  const connection = db()!.Connections.get('sqlite')!;
  return connection.Container.resolve(IndexQueryBuilder, [connection]);
}

function db() {
  return DI.get(Orm);
}

/**
 * Minimal `IQueryMiddleware` that does nothing but stay identifiable, so a test can
 * assert the order the pipeline was walked in.
 */
function fakeMiddleware(name: string): any {
  return {
    name,
    afterQuery: (data: any) => data,
    modelCreation: () => null as any,
    afterHydration: () => Promise.resolve(),
  };
}

describe('Query builder generic', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('clear columns', () => {
    const result = sqb().select('a').select('b').from('users').clearColumns().toDB();
    expect(result.expression).to.equal('SELECT * FROM `users`');
  });

  it('throw on invalid table', () => {
    expect(() => {
      sqb().select('*').from('');
    }).to.throw;

    expect(() => {
      sqb().select('*').from('  ');
    }).to.throw;
  });

  it('set & get schema', () => {
    const query = sqb().select('*').from('users').database('spine');

    expect(query.Database).to.equal('spine');
    expect(query.toDB().expression).to.equal('SELECT * FROM `spine`.`users`');
  });

  it('set & get alias', () => {
    const query = sqb().select('*').from('users', 'u');

    expect(query.TableAlias).to.equal('u');
    expect(query.toDB().expression).to.equal('SELECT `u`.* FROM `users` as `u`');
  });

  it('ensure table presents', () => {
    const table = '';

    expect(() => {
      sqb().select('*').from(table).toDB();
    }).to.throw();

    expect(() => {
      sqb().select('*').from(null as any).toDB();
    }).to.throw();
  });
 
});

describe('Where query builder', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('left join', () => {
    const qb = sqb().select('*').from('users');
    const result = qb.leftJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
    expect(result.expression).to.equal('SELECT `$users$`.* FROM `users` as `$users$` LEFT JOIN `adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId`');
  });

  it('left join qualifies the joined table with the database of its connection', () => {
    const qb = sqb().select('*').from('users');
    const database = qb.Driver.Options.Database;
    qb.Driver.Options.Database = 'archive';
    try {
      const result = qb.leftJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
      expect(result.expression).to.equal('SELECT `$users$`.* FROM `users` as `$users$` LEFT JOIN `archive`.`adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId`');
    } finally {
      qb.Driver.Options.Database = database;
    }
  });

  it('right join', () => {
    const qb = sqb().select('*').from('users');
    const result = qb.rightJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
    expect(result.expression).to.equal('SELECT `$users$`.* FROM `users` as `$users$` RIGHT JOIN `adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId`');
  });

  it('left outer join', () => {
    const qb = sqb().select('*').from('users');
    const result = qb.leftOuterJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
    expect(result.expression).to.equal('SELECT `$users$`.* FROM `users` as `$users$` LEFT OUTER JOIN `adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId`');
  });

  it('inner join', () => {
    const qb = sqb().select('*').from('users');
    const result = qb.innerJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
    expect(result.expression).to.equal('SELECT `$users$`.* FROM `users` as `$users$` INNER JOIN `adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId`');
  });

  it('right outer join', () => {
    const qb = sqb().select('*').from('users');
    const result = qb.rightOuterJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
    expect(result.expression).to.equal('SELECT `$users$`.* FROM `users` as `$users$` RIGHT OUTER JOIN `adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId`');
  });

  it('full outer join', () => {
    const qb = sqb().select('*').from('users');
    const result = qb.fullOuterJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
    expect(result.expression).to.equal('SELECT `$users$`.* FROM `users` as `$users$` FULL OUTER JOIN `adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId`');
  });

  it('cross join', () => {
    const qb = sqb().select('*').from('users');
    const result = qb.crossJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
    expect(result.expression).to.equal('SELECT `$users$`.* FROM `users` as `$users$` CROSS JOIN `adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId`');
  });

  it('multiple joins', () => {
    const qb = sqb().select('*').from('users');
    const result = qb.leftJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).leftJoin({ joinTable: 'account', joinTableAlias: 'account', joinTableForeignKey: 'accountId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
    expect(result.expression).to.equal('SELECT `$users$`.* FROM `users` as `$users$` LEFT JOIN `adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId` LEFT JOIN `account` as `account` ON `$users$`.`id` = `account`.`accountId`');
  });

  it('raw query joins', () => {
    const result = sqb().select('*').from('users').leftJoin(new RawQuery('client ON foo=bar')).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` LEFT JOIN client ON foo=bar');
  });

  it('clear where', () => {
    const result = sqb().select('*').from('users').where('id', '=', 1).clearWhere().toDB();
    expect(result.expression).to.equal('SELECT * FROM `users`');
  });

  it('where rlike', () => {
    const result = sqb().select('*').from('users').where('Name', 'rlike', '.*').toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `Name` RLIKE ?');
  });

  /**
   * A deferred (`Lazy`) where must not invent a table alias.
   *
   * `SqlLazyQueryStatement.build()` evaluates the callback against a CLONE of the owning builder.
   * It used to hand the owner's alias to `setAlias()` unconditionally, and `setAlias` treats a
   * blank argument as "generate one" - so a query that never declared an alias got a synthetic
   * `<sep><table><sep>` stamped on the clone, and every column the callback added came out
   * qualified against a name the FROM clause does not introduce (`Unknown column '$users$.id'`).
   */
  it('lazy where on an unaliased query must not synthesise an alias', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .andWhere(
        new Lazy(function (this: IWhereBuilder<unknown>) {
          this.whereIn('id', [1, 2]);
        }),
      )
      .toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` IN (?,?)');
    expect(result.bindings).to.be.an('array').to.include.members([1, 2]);
  });

  /**
   * The other half of the same contract: a REAL alias still has to reach the deferred callback,
   * or a deferred filter on a joined/aliased query would compile unqualified and collide with a
   * same-named column on another table in the query.
   */
  it('lazy where on an aliased query keeps qualifying against that alias', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .setAlias('u')
      .andWhere(
        new Lazy(function (this: IWhereBuilder<unknown>) {
          this.whereIn('id', [1, 2]);
        }),
      )
      .toDB();

    expect(result.expression).to.equal('SELECT `u`.* FROM `users` as `u` WHERE `u`.`id` IN (?,?)');
    expect(result.bindings).to.be.an('array').to.include.members([1, 2]);
  });

  it('where exists', () => {
    const result = sqb().select('*').from('users').whereExist(sqb().where('id', 1).from('comments') as ISelectQueryBuilder<ModelBase<unknown>>).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE EXISTS ( SELECT * FROM `comments` WHERE `id` = ? )');
  });

  it('where not exists', () => {
    const result = sqb().select('*').from('users').whereNotExists(sqb().where('id', 1).from('comments') as ISelectQueryBuilder<ModelBase<unknown>>).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE NOT EXISTS ( SELECT * FROM `comments` WHERE `id` = ? )');
  });

  it('where in', () => {
    const result = sqb().select('*').from('users').whereIn('id', [1, 2, 3]).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` IN (?,?,?)');
    expect(result.bindings).to.be.an('array').to.include.members([1, 2, 3]);
  });

  it('where not in', () => {
    const result = sqb().select('*').from('users').whereNotIn('id', [1, 2, 3]).toDB();
    expect(result.expression).to.eq('SELECT * FROM `users` WHERE `id` NOT IN (?,?,?)');
    expect(result.bindings).to.be.an('array').to.include.members([1, 2, 3]);
  });

  it('whereIn accepts a sub-query builder', () => {
    // Outer and inner bindings are deliberately DIFFERENT values ( 'x' vs 42 ) so a binding
    // array with the two swapped would fail this assertion instead of passing by coincidence.
    const result = sqb()
      .select('*')
      .from('users')
      .where('name', 'x')
      .whereIn('group_id', sqb().select('group_id').from('groups').where('user_id', 42) as ISelectQueryBuilder<ModelBase<unknown>>)
      .toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `name` = ? AND `group_id` IN ( SELECT `group_id` FROM `groups` WHERE `user_id` = ? )');
    expect(result.bindings).to.eql(['x', 42]);
  });

  it('whereNotIn accepts a sub-query builder', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .where('name', 'x')
      .whereNotIn('group_id', sqb().select('group_id').from('groups').where('user_id', 42) as ISelectQueryBuilder<ModelBase<unknown>>)
      .toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `name` = ? AND `group_id` NOT IN ( SELECT `group_id` FROM `groups` WHERE `user_id` = ? )');
    expect(result.bindings).to.eql(['x', 42]);
  });

  it('whereIn subquery qualifies the tested column with the outer alias', () => {
    // Mirrors 'lazy where on an aliased query keeps qualifying against that alias' above -
    // pins the `_columnWrap(..., _ownerBuilder.TableAlias)` path, which is otherwise
    // indistinguishable from an unqualified column in the un-aliased tests.
    const result = sqb()
      .select('*')
      .from('users')
      .setAlias('u')
      .whereIn('group_id', sqb().select('group_id').from('groups').where('user_id', 1) as ISelectQueryBuilder<ModelBase<unknown>>)
      .toDB();
    expect(result.expression).to.equal('SELECT `u`.* FROM `users` as `u` WHERE `u`.`group_id` IN ( SELECT `group_id` FROM `groups` WHERE `user_id` = ? )');
    expect(result.bindings).to.eql([1]);
  });

  it('cloned query keeps the IN sub-query predicate', () => {
    const query = sqb()
      .select('*')
      .from('users')
      .where('name', 'x')
      .whereIn('group_id', sqb().select('group_id').from('groups').where('user_id', 42) as ISelectQueryBuilder<ModelBase<unknown>>);

    const cloned = query.clone();

    expect(cloned.toDB().expression).to.equal(query.toDB().expression);
    expect(cloned.toDB().bindings).to.eql(query.toDB().bindings);
  });

  it('a correlated IN sub-query survives cloning, and correlates to the clone rather than the original', () => {
    // Degenerate-clone guard: an uncorrelated sub-query compiles identically whether or not
    // `clone()` re-correlates it, so that alone cannot catch a dropped `correlateWith()` call.
    // This gives the sub-query a Lazy predicate that reads `CorrelationSource` at compile time
    // ( same mechanism `ManyExistsRelationHandler` uses ), then asserts the clone's predicate
    // names the CLONE's alias, not the alias of the query it was cloned from.
    const inner = sqb().select('group_id').from('groups');
    inner.where(
      new Lazy(function (this: ISelectQueryBuilder) {
        const outer = this.CorrelationSource as ISelectQueryBuilder;
        this.where(new RawQuery(`\`groups\`.\`owner_id\` = \`${outer.TableAlias}\`.\`id\``));
      }),
    );

    const query = sqb().select('*').from('users');
    inner.correlateWith(query);
    query.whereIn('group_id', inner as ISelectQueryBuilder<ModelBase<unknown>>);

    const cloned = query.clone();

    query.setAlias('$users$');
    cloned.setAlias('$clone$');

    expect(query.toDB().expression).to.contain('`groups`.`owner_id` = `$users$`.`id`');
    expect(cloned.toDB().expression).to.contain('`groups`.`owner_id` = `$clone$`.`id`');
  });

  // These used to expect FIND_IN_SET. That is MySQL and nothing else, and this is
  // the package every driver inherits from — SQLite and MSSQL took it and failed at
  // the database. The shared implementation is now portable; the FIND_IN_SET shape
  // is asserted in orm-mysql, against the driver that has the function.
  it('where in set', () => {
    const result = sqb().select('*').from('users').whereInSet('tags', ['admin', 'user']).toDB();
    expect(result.expression).to.equal("SELECT * FROM `users` WHERE ((`tags` = ? OR `tags` LIKE ? ESCAPE '~' OR `tags` LIKE ? ESCAPE '~' OR `tags` LIKE ? ESCAPE '~') OR (`tags` = ? OR `tags` LIKE ? ESCAPE '~' OR `tags` LIKE ? ESCAPE '~' OR `tags` LIKE ? ESCAPE '~'))");
    expect(result.bindings).to.be.an('array').to.include.members(['admin', 'user']);
  });

  it('where not in set', () => {
    const result = sqb().select('*').from('users').whereNotInSet('tags', ['admin', 'user']).toDB();
    expect(result.expression).to.equal("SELECT * FROM `users` WHERE (NOT (`tags` = ? OR `tags` LIKE ? ESCAPE '~' OR `tags` LIKE ? ESCAPE '~' OR `tags` LIKE ? ESCAPE '~') AND NOT (`tags` = ? OR `tags` LIKE ? ESCAPE '~' OR `tags` LIKE ? ESCAPE '~' OR `tags` LIKE ? ESCAPE '~'))");
    expect(result.bindings).to.be.an('array').to.include.members(['admin', 'user']);
  });

  it('where between', () => {
    const result = sqb().select('*').from('users').whereBetween('id', [1, 2]).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` BETWEEN ? AND ?');
    expect(result.bindings).to.be.an('array').to.include.members([1, 2]);
  });

  it('where not between', () => {
    const result = sqb().select('*').from('users').whereNotBetween('id', [1, 2]).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` NOT BETWEEN ? AND ?');
    expect(result.bindings).to.be.an('array').to.include.members([1, 2]);
  });

  it('where simple and', () => {
    const result = sqb().select('*').from('users').where('id', 1).where('email', 'spine@spine.pl').toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` = ? AND `email` = ?');
    expect(result.bindings).to.be.an('array').to.include('spine@spine.pl');
  });

  it('where simple or', () => {
    const result = sqb().select('*').from('users').where('id', 1).orWhere('email', 'spine@spine.pl').toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` = ? OR `email` = ?');
    expect(result.bindings).to.be.an('array').to.include.members([1, 'spine@spine.pl']);
  });

  it('where nested expressions', () => {
    const result = sqb().select('*').from('users').where('id', 1).orWhere('email', 'spine@spine.pl').toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` = ? OR `email` = ?');
  });

  it('where true && where false', () => {
    let result = sqb().select('*').from('users').where(true).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE 1 = 1');

    result = sqb().select('*').from('users').where(false).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE 1 = 0');
  });

  it('Should convert date to sql', () => {
    let result = sqb().select('*').from('users').where('CreatedAt', new Date('2022-07-21T09:35:31.820Z')).toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `CreatedAt` = ?');
    expect(result.bindings![0]).to.equal('2022-07-21 09:35:31.820');

    result = sqb().select('*').from('users').where('CreatedAt', DateTime.fromISO('2022-07-21T09:35:31.820Z')).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `CreatedAt` = ?');
    expect(result.bindings![0]).to.equal('2022-07-21 09:35:31.820');
  });

  it('Should resolve datetime in where as object', () => {
    let result = sqb()
      .select('*')
      .from('users')
      .where({
        CreatedAt: new Date('2022-07-21 11:35:31.820 +02:00'),
      })
      .toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `CreatedAt` = ?');
    expect(result.bindings![0]).to.equal('2022-07-21 09:35:31.820');

    result = sqb()
      .select('*')
      .from('users')
      .where({
        CreatedAt: DateTime.fromISO('2022-07-21T09:35:31.820Z'),
      })
      .toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `CreatedAt` = ?');
    expect(result.bindings![0]).to.equal('2022-07-21 09:35:31.820');
  });

  it('where with nested expressions', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .where(function () {
        this.where('a', 1).where('b', 2);
      })
      .orWhere(function () {
        this.where('c', 1).where('d', 2);
      })
      .orWhere('f', 3)
      .toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` WHERE ( `a` = ? AND `b` = ? ) OR ( `c` = ? AND `d` = ? ) OR `f` = ?');
  });

  it('where(a).where(b).orWhere(c) keeps per-statement boolean (a AND b OR c)', () => {
    const result = sqb().select('*').from('users').where('a', 1).where('b', 2).orWhere('c', 3).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `a` = ? AND `b` = ? OR `c` = ?');
    expect(result.bindings).to.deep.equal([1, 2, 3]);
  });

  it('orWhere(a).andWhere(b) is not rewritten to all-AND (a OR b)', () => {
    const result = sqb().select('*').from('users').orWhere('a', 1).andWhere('b', 2).toDB();
    // first statement has no leading connector; second carries its own AND
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `a` = ? AND `b` = ?');

    const result2 = sqb().select('*').from('users').where('a', 1).orWhere('b', 2).andWhere('c', 3).toDB();
    expect(result2.expression).to.equal('SELECT * FROM `users` WHERE `a` = ? OR `b` = ? AND `c` = ?');
    expect(result2.bindings).to.deep.equal([1, 2, 3]);
  });

  it('nested function-where still groups with parens under mixed connectors', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .where('x', 0)
      .orWhere(function () {
        this.where('a', 1).where('b', 2);
      })
      .where('y', 9)
      .toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `x` = ? OR ( `a` = ? AND `b` = ? ) AND `y` = ?');
  });

  it('whereIn / whereNull mixed with orWhere connect per-statement', () => {
    const result = sqb().select('*').from('users').where('a', 1).orWhere('b', 2).whereIn('c', [3, 4]).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `a` = ? OR `b` = ? AND `c` IN (?,?)');

    const result2 = sqb().select('*').from('users').whereNull('a').orWhere('b', 2).toDB();
    expect(result2.expression).to.equal('SELECT * FROM `users` WHERE `a` IS NULL OR `b` = ?');
  });

  it('where RAW expressions', () => {
    const result = sqb().select('*').from('users').where(RawQuery.create('foo = bar AND zar.id = tar.id')).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE foo = bar AND zar.id = tar.id');
  });

  it('where explicit operator', () => {
    const result = sqb().select('*').from('users').where('id', '>=', 1).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` >= ?');

    expect(() => {
      sqb().select('*').from('users').where('id', '>==', 1).toDB();
    }).to.throw();
  });

  it('where object with datetime', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .where({
        created_at: DateTime.fromFormat('29/01/2023', 'dd/MM/yyyy', { zone: 'utc' }),
      })
      .toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `created_at` = ?');
    expect(result.bindings).to.be.an('array').to.include('2023-01-29 00:00:00.000');
  });

  it('where object should filter undefined vals but compile empty arrays to FALSE ( B4b )', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .where({
        id: undefined,
        active: [],
      })
      .toDB();

    // empty array => `IN ()` => match nothing (1 = 0), NOT "no condition"
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE 1 = 0');
  });

  it('whereIn with empty array matches nothing ( B4b )', () => {
    const result = sqb().select('*').from('users').whereIn('id', []).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE 1 = 0');
  });

  it('where(col, "=", null) compiles to IS NULL ( B6 )', () => {
    const result = sqb().select('*').from('users').where('id', '=', null).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` IS NULL');
  });

  it('where(col, "!=", null) compiles to IS NOT NULL ( B6 )', () => {
    const result = sqb().select('*').from('users').where('id', '!=', null).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` IS NOT NULL');
  });

  it('whereNot(col, null) compiles to IS NOT NULL ( B6 )', () => {
    const result = sqb().select('*').from('users').whereNot('id', null).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` IS NOT NULL');
  });

  it('where(col, ">", null) throws ( B6 )', () => {
    expect(() => {
      sqb().select('*').from('users').where('id', '>', null).toDB();
    }).to.throw(InvalidArgument);
  });

  it('where object with arrays', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .where({
        id: [1],
        active: [true],
      })
      .toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` IN (?) AND `active` IN (?)');
  });

  it('where object as argument', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .where({
        id: 1,
        active: true,
      })
      .toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` WHERE `id` = ? AND `active` = ?');
    expect(result.bindings).to.be.an('array').to.include(1).and.include(1);
  });

  it('where throws if value is undefined', () => {
    expect(() => {
      sqb().select('*').from('users').where('id', undefined).toDB();
    }).to.throw;
  });
});

describe('Delete query builder', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');

    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('Simple delete', () => {
    const result = dqb().from('users').database('spine').where('active', false).toDB();
    expect(result.expression).to.equal('DELETE FROM `spine`.`users` WHERE `active` = ?');
  });

  it('Should delete with datetime', () => {
    const result = dqb().from('users').database('spine').where('CreatedAt', DateTime.fromISO('2022-07-21T09:35:31.820Z')).toDB();
    expect(result.expression).to.equal('DELETE FROM `spine`.`users` WHERE `CreatedAt` = ?');
    expect(result.bindings![0]).to.equal('2022-07-21 09:35:31.820');
  });

  it('Simple truncate', () => {
    const result = db()!.Connections.get('sqlite')!.truncate('users').database('spine').toDB();
    expect(result.expression).to.equal('TRUNCATE TABLE `spine`.`users`');
  });
});

/** The model descriptors read their columns from tableInfo() on every Orm resolve, so each suite that queries these models must stub it. */
function stubRelationTables() {
    const tableInfoStub = sinon.stub(FakeSqliteDriver.prototype, 'tableInfo');
    tableInfoStub
      .withArgs('RelationTable', undefined)
      .returns(
        new Promise((resolve) => {
          resolve([
            {
              Type: 'INT',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'INT',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: true,
              AutoIncrement: true,
              Name: 'Id',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
            {
              Type: 'INT',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'INT',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: true,
              AutoIncrement: true,
              Name: 'relation_id',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
            {
              Type: 'INT',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'INT',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: true,
              AutoIncrement: true,
              Name: 'relation2_id',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
          ]);
        }),
      )
      .withArgs('RelationTable2', undefined)
      .returns(
        new Promise((resolve) => {
          resolve([
            {
              Type: 'INT',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'INT',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: true,
              AutoIncrement: true,
              Name: 'Id',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
            {
              Type: 'VARCHAR',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'VARCHAR',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: true,
              AutoIncrement: true,
              Name: 'RelationProperty',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
          ]);
        }),
      )
      .withArgs('RelationTable3', undefined)
      .returns(
        new Promise((resolve) => {
          resolve([
            {
              Type: 'INT',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'INT',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: true,
              AutoIncrement: true,
              Name: 'Id',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
            {
              Type: 'VARCHAR',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'VARCHAR',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: true,
              AutoIncrement: true,
              Name: 'RelationProperty3',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
          ]);
        }),
      )
      .withArgs('JoinTable', undefined)
      .returns(
        new Promise((resolve) => {
          resolve([
            {
              Type: 'INT',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'INT',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: true,
              AutoIncrement: true,
              Name: 'Id',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
            {
              Type: 'INT',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'INT',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: false,
              AutoIncrement: false,
              Name: 'owner_id',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
            {
              Type: 'INT',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'INT',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: false,
              AutoIncrement: false,
              Name: 'target_id',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
          ]);
        }),
      )
      .withArgs('RelationTable4', undefined)
      .returns(
        new Promise((resolve) => {
          resolve([
            {
              Type: 'INT',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'INT',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: true,
              AutoIncrement: true,
              Name: 'Id',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
            {
              Type: 'VARCHAR',
              MaxLength: 0,
              Comment: '',
              DefaultValue: null,
              NativeType: 'VARCHAR',
              Unsigned: false,
              Nullable: true,
              PrimaryKey: false,
              AutoIncrement: false,
              Name: 'Model4Property',
              Converter: null,
              Schema: 'sqlite',
              Unique: false,
              Uuid: false,
              Ignore: false,
              IsForeignKey: false,
              ForeignKeyDescription: null,
              Aggregate: false,
              Virtual: false,
            },
          ]);
        }),
      );
  return tableInfoStub;
}

describe('Relations query builder', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');

     
    stubRelationTables();

    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
    sinon.restore();
  });

  it('join callback where goes into ON clause not main WHERE', () => {
    // A where condition supplied via the join callback must be emitted in the
    // join's ON clause, otherwise a LEFT JOIN is silently narrowed into an
    // inner filter (rows the outer join is meant to keep get filtered out).
    const result = RelationModel.where('Id', 1)
      .leftJoin('Relation', function (this: IWhereBuilder<RelationModel2>) {
        this.where('RelationProperty', 'foo');
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('SELECT `$RelationTable$`.* FROM `RelationTable` as `$RelationTable$` LEFT JOIN `RelationTable2` as `$RelationModel2$` ON `$RelationTable$`.`relation_id` = `$RelationModel2$`.`Id` AND ( `$RelationModel2$`.`RelationProperty` = ? ) WHERE `$RelationTable$`.`Id` = ?');

    // join binding must come before the main WHERE binding (ON precedes WHERE in SQL)
    expect(result.bindings).to.deep.equal(['foo', 1]);
  });

  it('compiles a join under the alias JoinStatement.Joined names', () => {
    const byRelation = RelationModel.where('Id', 1).leftJoin('Relation', function (this: IWhereBuilder<RelationModel2>) {
      this.where('Id', 5);
    });
    const byOptions = RelationModel.query().leftJoin({ joinModel: RelationModel2, joinTableAlias: 'r2', sourceTablePrimaryKey: 'relation_id', joinTableForeignKey: 'Id' });

    for (const [query, alias] of [
      [byRelation, '$RelationModel2$'],
      [byOptions, 'r2'],
    ] as const) {
      const joined = query.JoinStatements.filter((s): s is JoinStatement => s instanceof JoinStatement).map((s) => s.Joined);
      expect(joined.map((j) => [j.table, j.alias, j.model])).to.deep.equal([['RelationTable2', alias, RelationModel2]]);
      expect((query.toDB() as ICompilerOutput).expression).to.contain(`LEFT JOIN \`RelationTable2\` as \`${alias}\` ON`);
    }
  });

  it('join callback with multiple where conditions combines them in ON clause', () => {
    const result = RelationModel.where('Id', 1)
      .leftJoin('Relation', function (this: IWhereBuilder<RelationModel2>) {
        this.where('RelationProperty', 'foo');
        this.where('Id', 5);
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('SELECT `$RelationTable$`.* FROM `RelationTable` as `$RelationTable$` LEFT JOIN `RelationTable2` as `$RelationModel2$` ON `$RelationTable$`.`relation_id` = `$RelationModel2$`.`Id` AND ( `$RelationModel2$`.`RelationProperty` = ? AND `$RelationModel2$`.`Id` = ? ) WHERE `$RelationTable$`.`Id` = ?');
    expect(result.bindings).to.deep.equal(['foo', 5, 1]);
  });

  it('brackets an orWhere of a leftJoin callback inside ON', () => {
    const result = RelationModel.where('Id', 1)
      .leftJoin('Relation', function (this: IWhereBuilder<RelationModel2>) {
        this.where('RelationProperty', 'foo').orWhere('Id', 5);
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('SELECT `$RelationTable$`.* FROM `RelationTable` as `$RelationTable$` LEFT JOIN `RelationTable2` as `$RelationModel2$` ON `$RelationTable$`.`relation_id` = `$RelationModel2$`.`Id` AND ( `$RelationModel2$`.`RelationProperty` = ? OR `$RelationModel2$`.`Id` = ? ) WHERE `$RelationTable$`.`Id` = ?');
    expect(result.bindings).to.deep.equal(['foo', 5, 1]);
  });

  it('brackets an orWhere of an innerJoin callback inside ON', () => {
    const result = RelationModel.where('Id', 1)
      .innerJoin('Relation', function (this: IWhereBuilder<RelationModel2>) {
        this.where('RelationProperty', 'foo').orWhere('Id', 5);
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('SELECT `$RelationTable$`.* FROM `RelationTable` as `$RelationTable$` INNER JOIN `RelationTable2` as `$RelationModel2$` ON `$RelationTable$`.`relation_id` = `$RelationModel2$`.`Id` AND ( `$RelationModel2$`.`RelationProperty` = ? OR `$RelationModel2$`.`Id` = ? ) WHERE `$RelationTable$`.`Id` = ?');
    expect(result.bindings).to.deep.equal(['foo', 5, 1]);
  });

  it('brackets an orWhere of a join query callback inside ON', () => {
    const result = RelationModel.where('Id', 1)
      .leftJoin(
        'Relation',
        function (this: IWhereBuilder<RelationModel2>) {
          this.where('RelationProperty', 'foo');
        },
        function (this: ISelectQueryBuilder<RelationModel2>) {
          this.orWhere('Id', 5);
        },
      )
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('SELECT `$RelationTable$`.* FROM `RelationTable` as `$RelationTable$` LEFT JOIN `RelationTable2` as `$RelationModel2$` ON `$RelationTable$`.`relation_id` = `$RelationModel2$`.`Id` AND ( ( `$RelationModel2$`.`RelationProperty` = ? ) OR `$RelationModel2$`.`Id` = ? ) WHERE `$RelationTable$`.`Id` = ?');
    expect(result.bindings).to.deep.equal(['foo', 5, 1]);
  });

  it('brackets an orWhere of a join options callback inside ON', () => {
    const result = RelationModel.where('Id', 1)
      .innerJoin({
        joinModel: RelationModel2,
        sourceTablePrimaryKey: 'relation_id',
        joinTableForeignKey: 'Id',
        callback: function (this: IWhereBuilder<RelationModel2>) {
          this.where('RelationProperty', 'foo');
        },
        queryCallback: function (this: ISelectQueryBuilder<RelationModel2>) {
          this.where('Id', 5).orWhere('Id', 6);
        },
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('SELECT `$RelationTable$`.* FROM `RelationTable` as `$RelationTable$` INNER JOIN `RelationTable2` as `$RelationModel2$` ON `$RelationTable$`.`relation_id` = `$RelationModel2$`.`Id` AND ( ( `$RelationModel2$`.`RelationProperty` = ? ) AND `$RelationModel2$`.`Id` = ? OR `$RelationModel2$`.`Id` = ? ) WHERE `$RelationTable$`.`Id` = ?');
    expect(result.bindings).to.deep.equal(['foo', 5, 6, 1]);
  });

  it('brackets an orWhere of a join query callback behind an empty callback', () => {
    const result = RelationModel.where('Id', 1)
      .leftJoin(
        'Relation',
        function () {
          /* no condition of its own */
        },
        function (this: ISelectQueryBuilder<RelationModel2>) {
          this.orWhere('Id', 5);
        },
      )
      .toDB() as ICompilerOutput;

    expect(result.expression).to.contain('ON `$RelationTable$`.`relation_id` = `$RelationModel2$`.`Id` AND ( `$RelationModel2$`.`Id` = ? ) WHERE');
    expect(result.bindings).to.deep.equal([5, 1]);
  });

  it('brackets a raw OR of a join query callback inside ON', () => {
    const result = RelationModel.where('Id', 1)
      .leftJoin(
        'Relation',
        function () {
          /* no condition of its own */
        },
        function (this: ISelectQueryBuilder<RelationModel2>) {
          this.where(RawQuery.create('RelationProperty = ? OR Id = ?', ['foo', 5]));
        },
      )
      .toDB() as ICompilerOutput;

    expect(result.expression).to.contain('ON `$RelationTable$`.`relation_id` = `$RelationModel2$`.`Id` AND ( RelationProperty = ? OR Id = ? ) WHERE');
    expect(result.bindings).to.deep.equal(['foo', 5, 1]);
  });

  it('left join with callback stays a LEFT JOIN', () => {
    // regression: the join callback must not fold its condition into the main
    // WHERE, which would turn this LEFT JOIN into an effective inner join.
    const result = RelationModel.where('Id', 1)
      .leftJoin('Relation', function (this: IWhereBuilder<RelationModel2>) {
        this.where('RelationProperty', 'foo');
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.match(/LEFT JOIN `RelationTable2`/);
    // condition belongs to ON, so the WHERE must only contain the source filter
    expect(result.expression).to.match(/WHERE `\$RelationTable\$`\.`Id` = \?$/);
    expect(result.expression).to.not.match(/WHERE.*RelationProperty/);
  });

  it('should query by relation in where', () => {
    const result = RelationModel.where({ Relation: 1 }).toDB() as ICompilerOutput;
    expect(result.expression).to.equal('SELECT * FROM `RelationTable` WHERE `relation_id` = ?');
    expect(result.bindings![0]).to.equal(1);

    const result2 = RelationModel.where({ Relation: new RelationModel2({ Id: 2 }) }).toDB() as ICompilerOutput;
    expect(result2.expression).to.equal('SELECT * FROM `RelationTable` WHERE `relation_id` = ?');
    expect(result2.bindings![0]).to.equal(2);

    const result3 = RelationModel.where('Relation', 1).toDB() as ICompilerOutput;
    expect(result3.expression).to.equal('SELECT * FROM `RelationTable` WHERE `relation_id` = ?');
    expect(result3.bindings![0]).to.equal(1);

    const result4 = RelationModel.where('Relation', new RelationModel2({ Id: 2 })).toDB() as ICompilerOutput;
    expect(result4.expression).to.equal('SELECT * FROM `RelationTable` WHERE `relation_id` = ?');
    expect(result4.bindings![0]).to.equal(2);
  });

  it('belongsTo simple', () => {
    const result = RelationModel.where('Id', 1).populate('Relation').toDB() as ICompilerOutput;

    expect(result.expression).to.equal('SELECT `$RelationModel$`.*,`$Relation$`.`Id` as `$Relation$.Id`,`$Relation$`.`RelationProperty` as `$Relation$.RelationProperty` FROM `RelationTable` as `$RelationModel$` LEFT JOIN `RelationTable2` as `$Relation$` ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` WHERE `$RelationModel$`.`Id` = ?');
  });

  it('belongsTo nested', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.populate('Relation3');
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('SELECT `$RelationModel$`.*,`$Relation$`.`Id` as `$Relation$.Id`,`$Relation$`.`RelationProperty` as `$Relation$.RelationProperty`,`$Relation$.$Relation3$`.`Id` as `$Relation$.$Relation3$.Id`,`$Relation$.$Relation3$`.`RelationProperty` as `$Relation$.$Relation3$.RelationProperty` FROM `RelationTable` as `$RelationModel$` LEFT JOIN `RelationTable2` as `$Relation$` ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` LEFT JOIN `RelationTable2` as `$Relation$.$Relation3$` ON `$Relation$`.`relation3_id` = `$Relation$.$Relation3$`.`Id` WHERE `$RelationModel$`.`Id` = ?');
  });

  it('order by a belongsTo relation column sorts the parent rows by the joined table', () => {
    const result = RelationModel.where('Id', 1).populate('Relation').order('Relation.RelationProperty', SortOrder.DESC).toDB() as ICompilerOutput;

    expect(result.expression).to.match(/ORDER BY `\$Relation\$`\.`RelationProperty` DESC$/);
  });

  it('order by a relation column keeps the wrapper of the sort', () => {
    const result = RelationModel.where('Id', 1).order({ column: 'Relation.RelationProperty', order: SortOrder.DESC, wrapper: TextWrapper }).toDB() as ICompilerOutput;

    expect(result.expression).to.match(/ORDER BY CAST\(`\$Relation\$`\.`RelationProperty` AS TEXT\) DESC$/);
  });

  it('order by a relation column keeps its place ahead of the fallback', () => {
    const result = RelationModel.where('Id', 1)
      .order([
        { column: 'Relation.RelationProperty', order: SortOrder.ASC },
        { column: 'Id', order: SortOrder.DESC },
      ])
      .toDB() as ICompilerOutput;

    expect(result.expression).to.match(/ORDER BY `\$Relation\$`\.`RelationProperty` ASC, `\$RelationModel\$`\.`Id` DESC$/);
  });

  it('order by a column two relations away keeps its place ahead of the fallback', () => {
    const result = RelationModel.where('Id', 1)
      .order([
        { column: 'Relation.Relation3.RelationProperty', order: SortOrder.ASC },
        { column: 'Id', order: SortOrder.DESC },
      ])
      .toDB() as ICompilerOutput;

    expect(result.expression).to.match(/ORDER BY `\$Relation\$\.\$Relation3\$`\.`RelationProperty` ASC, `\$RelationModel\$`\.`Id` DESC$/);
  });

  it('order keeps the requested sequence when own and relation columns interleave', () => {
    const plainFirst = RelationModel.where('Id', 1)
      .order([
        { column: 'Id', order: SortOrder.DESC },
        { column: 'Relation.RelationProperty', order: SortOrder.ASC },
      ])
      .toDB() as ICompilerOutput;
    expect(plainFirst.expression).to.match(/ORDER BY `\$RelationModel\$`\.`Id` DESC, `\$Relation\$`\.`RelationProperty` ASC$/);

    const interleaved = RelationModel.where('Id', 1)
      .order([
        { column: 'Relation.RelationProperty', order: SortOrder.ASC },
        { column: 'Id', order: SortOrder.DESC },
        { column: 'Relation.Relation3.RelationProperty', order: SortOrder.DESC },
        { column: 'Relation.Id', order: SortOrder.ASC },
      ])
      .toDB() as ICompilerOutput;
    expect(interleaved.expression).to.match(/ORDER BY `\$Relation\$`\.`RelationProperty` ASC, `\$RelationModel\$`\.`Id` DESC, `\$Relation\$\.\$Relation3\$`\.`RelationProperty` DESC, `\$Relation\$`\.`Id` ASC$/);
  });

  it('order by a relation column still follows sorts set on the relation in populate()', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.order('Id', SortOrder.DESC);
      })
      .order([
        { column: 'Relation.RelationProperty', order: SortOrder.ASC },
        { column: 'Id', order: SortOrder.DESC },
      ])
      .toDB() as ICompilerOutput;

    expect(result.expression).to.match(/ORDER BY `\$Relation\$`\.`RelationProperty` ASC, `\$RelationModel\$`\.`Id` DESC, `\$Relation\$`\.`Id` DESC$/);
  });

  it('a clone taken after compiling keeps the relation sort in its place', () => {
    const query = RelationModel.where('Id', 1).order([
      { column: 'Relation.RelationProperty', order: SortOrder.ASC },
      { column: 'Id', order: SortOrder.DESC },
    ]);
    query.toDB();

    const result = query.clone().toDB() as ICompilerOutput;
    expect(result.expression).to.match(/ORDER BY `\$Relation\$`\.`RelationProperty` ASC, `\$RelationModel\$`\.`Id` DESC$/);
  });

  it('order by a column the model does not have is a bad argument, not a driver error', () => {
    expect(() => RelationModel.where('Id', 1).order('nope', SortOrder.ASC).toDB()).to.throw(InvalidArgument, /Cannot order by nope/);
    expect(() => RelationModel.where('Id', 1).order('Relation.nope', SortOrder.ASC).toDB()).to.throw(InvalidArgument, /Cannot order by nope/);
  });

  it('order by a select alias is allowed', () => {
    const result = RelationModel.query().select('Id', 'ident').order('ident', SortOrder.ASC).toDB() as ICompilerOutput;

    expect(result.expression).to.match(/ORDER BY `ident` ASC$/);
  });

  it('belongsTo with custom keys', () => {
    const result = RelationModel.where('Id', 1).populate('Relation2').toDB() as ICompilerOutput;
    expect(result.expression).to.equal('SELECT `$RelationModel$`.*,`$Relation2$`.`Id` as `$Relation2$.Id`,`$Relation2$`.`RelationProperty` as `$Relation2$.RelationProperty` FROM `RelationTable` as `$RelationModel$` LEFT JOIN `RelationTable2` as `$Relation2$` ON `$RelationModel$`.`fK_Id` = `$Relation2$`.`pK_Id` WHERE `$RelationModel$`.`Id` = ?');
  });

  it('hasManyToMany', async () => {
    const relStub = sinon
      .stub(FakeSqliteDriver.prototype, 'executeOnDb')
      .onFirstCall()
      .returns(
        new Promise((resolve) => {
          resolve([
            {
              Id: 1,
            },
            {
              Id: 2,
            },
          ]);
        }),
      )
      .onSecondCall()
      .returns(
        new Promise((resolve) => {
          resolve([]);
        }),
      );

    const result = await RelationModel3.all().populate('Models');

    expect(relStub.calledTwice).to.be.true;
    expect(result).to.be.not.null;
    expect(relStub.firstCall.args[0]).to.equal('SELECT * FROM `RelationTable3`');
    expect(relStub.secondCall.args[0]).to.equal('SELECT `$JoinTable$`.`Id`,`$JoinTable$`.`owner_id`,`$JoinTable$`.`target_id`,`$Models$`.`Id` as `$Models$.Id`,`$Models$`.`Model4Property` as `$Models$.Model4Property` FROM `JoinTable` as `$JoinTable$` INNER JOIN `RelationTable4` as `$Models$` ON `$JoinTable$`.`target_id` = `$Models$`.`Id` WHERE `$JoinTable$`.`owner_id` IN (?,?)');
  });
});

describe('whereOnJoin', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    stubRelationTables();
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
    sinon.restore();
  });

  it('scopes populate condition to the relation JOIN ON clause', () => {
    // condition marked with whereOnJoin on a populated BelongsTo relation must be
    // emitted in the LEFT JOIN ON clause, not in the parent query WHERE - otherwise
    // parent rows without a matching relation row are silently dropped
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.whereOnJoin(function () {
          this.where('RelationProperty', 'foo');
        });
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal(
      'SELECT `$RelationModel$`.*,`$Relation$`.`Id` as `$Relation$.Id`,`$Relation$`.`RelationProperty` as `$Relation$.RelationProperty` FROM `RelationTable` as `$RelationModel$` LEFT JOIN `RelationTable2` as `$Relation$` ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` AND ( `$Relation$`.`RelationProperty` = ? ) WHERE `$RelationModel$`.`Id` = ?',
    );

    // ON binding must come before the WHERE binding (ON precedes WHERE in SQL)
    expect(result.bindings).to.deep.equal(['foo', 1]);
  });

  it('names a join nested under a populate with the dotted alias inside the populate parentheses', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.leftJoin({ joinModel: RelationModel3, sourceTablePrimaryKey: 'Id', joinTableForeignKey: 'Id' });
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.contain(' LEFT JOIN (`RelationTable2` as `$Relation$` LEFT JOIN `RelationTable3` as `$Relation.RelationModel3$` ON ');
  });

  it('behaves like normal WHERE on a root query', () => {
    const result = RelationModel.where('Id', 1)
      .whereOnJoin(function () {
        this.where('Id', 5);
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('SELECT * FROM `RelationTable` WHERE `Id` = ? AND `Id` = ?');
    expect(result.bindings).to.deep.equal([1, 5]);
  });

  it('does not change plain populate callback conditions (parent WHERE)', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.where('RelationProperty', 'foo');
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal(
      'SELECT `$RelationModel$`.*,`$Relation$`.`Id` as `$Relation$.Id`,`$Relation$`.`RelationProperty` as `$Relation$.RelationProperty` FROM `RelationTable` as `$RelationModel$` LEFT JOIN `RelationTable2` as `$Relation$` ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` WHERE `$RelationModel$`.`Id` = ? AND ( `$Relation$`.`RelationProperty` = ? )',
    );
    expect(result.bindings).to.deep.equal([1, 'foo']);
  });

  it('a clone taken after compile keeps a Lazy where of a populate callback', () => {
    const query = RelationModel.where('Id', 1).populate('Relation', function () {
      this.where(
        new Lazy(function (this: IWhereBuilder<unknown>) {
          this.where('RelationProperty', 'foo');
        }),
      );
    });
    const compiled = query.toDB() as ICompilerOutput;

    expect(compiled.expression).to.contain('WHERE `$RelationModel$`.`Id` = ? AND ( `$Relation$`.`RelationProperty` = ? )');
    expect(query.clone().toDB()).to.deep.equal(compiled);
  });

  it('keeps an aggregate condition of a populate callback in HAVING, out of the WHERE group', () => {
    const column = extractModelDescriptor(RelationModel2)!.Columns.find((c) => c.Name === 'RelationProperty')!;
    column.Aggregate = true;
    try {
      const result = RelationModel.where('Id', 1)
        .populate('Relation', function () {
          this.where('Id', 99);
          this.where('RelationProperty', 'foo');
        })
        .toDB() as ICompilerOutput;

      expect(result.expression).to.match(/ WHERE `\$RelationModel\$`\.`Id` = \? AND \( `\$Relation\$`\.`Id` = \? \) HAVING `RelationProperty` = \?$/);
      expect(result.bindings).to.deep.equal([1, 99, 'foo']);
    } finally {
      column.Aggregate = false;
    }
  });

  it('splits tagged and untagged conditions between ON and WHERE', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.where('Id', 99);
        this.whereOnJoin(function () {
          this.where('RelationProperty', 'foo');
        });
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal(
      'SELECT `$RelationModel$`.*,`$Relation$`.`Id` as `$Relation$.Id`,`$Relation$`.`RelationProperty` as `$Relation$.RelationProperty` FROM `RelationTable` as `$RelationModel$` LEFT JOIN `RelationTable2` as `$Relation$` ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` AND ( `$Relation$`.`RelationProperty` = ? ) WHERE `$RelationModel$`.`Id` = ? AND ( `$Relation$`.`Id` = ? )',
    );
    expect(result.bindings).to.deep.equal(['foo', 1, 99]);
  });

  it('supports complex conditions in ON via nested where group', () => {
    // OR / grouped conditions go through a nested where callback - the whole group
    // compiles as a single parenthesized statement inside the JOIN ON clause
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.whereOnJoin(function () {
          this.where(function () {
            this.where('RelationProperty', 'foo').orWhere('RelationProperty', 'bar');
          });
        });
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.contain('ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` AND ( `$Relation$`.`RelationProperty` = ? OR `$Relation$`.`RelationProperty` = ? ) WHERE');
    expect(result.bindings).to.deep.equal(['foo', 'bar', 1]);
  });

  it('keeps an orWhere of whereOnJoin as OR, bracketed inside ON', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.whereOnJoin(function () {
          this.where('RelationProperty', 'foo').orWhere('RelationProperty', 'bar');
        });
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.contain('ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` AND ( `$Relation$`.`RelationProperty` = ? OR `$Relation$`.`RelationProperty` = ? ) WHERE');
    expect(result.bindings).to.deep.equal(['foo', 'bar', 1]);
  });

  it('brackets a raw OR of whereOnJoin inside ON', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.whereOnJoin(function () {
          this.where(RawQuery.create('RelationProperty = ? OR Id = ?', ['foo', 5]));
        });
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.contain('ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` AND ( RelationProperty = ? OR Id = ? ) WHERE');
    expect(result.bindings).to.deep.equal(['foo', 5, 1]);
  });

  it('brackets a raw value with an OR in a single whereOnJoin condition inside ON', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.whereOnJoin(function () {
          this.where('Id', '=', RawQuery.create('5 OR 1 = 1'));
        });
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.contain('ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` AND ( `$Relation$`.`Id` = 5 OR 1 = 1 ) WHERE');
  });

  it('brackets a lazy OR of whereOnJoin inside ON', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.whereOnJoin(function () {
          this.where(
            new Lazy(function (this: IWhereBuilder<unknown>) {
              this.where(RawQuery.create('RelationProperty = ? OR Id = ?', ['foo', 5]));
            }),
          );
        });
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.contain('ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` AND ( RelationProperty = ? OR Id = ? ) WHERE');
    expect(result.bindings).to.deep.equal(['foo', 5, 1]);
  });

  it('scopes nested populate condition to the nested JOIN', () => {
    const result = RelationModel.where('Id', 1)
      .populate('Relation', function () {
        this.populate('Relation3', function () {
          this.whereOnJoin(function () {
            this.where('RelationProperty', 'bar');
          });
        });
      })
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal(
      'SELECT `$RelationModel$`.*,`$Relation$`.`Id` as `$Relation$.Id`,`$Relation$`.`RelationProperty` as `$Relation$.RelationProperty`,`$Relation$.$Relation3$`.`Id` as `$Relation$.$Relation3$.Id`,`$Relation$.$Relation3$`.`RelationProperty` as `$Relation$.$Relation3$.RelationProperty` FROM `RelationTable` as `$RelationModel$` LEFT JOIN `RelationTable2` as `$Relation$` ON `$RelationModel$`.`relation_id` = `$Relation$`.`Id` LEFT JOIN `RelationTable2` as `$Relation$.$Relation3$` ON `$Relation$`.`relation3_id` = `$Relation$.$Relation3$`.`Id` AND ( `$Relation$.$Relation3$`.`RelationProperty` = ? ) WHERE `$RelationModel$`.`Id` = ?',
    );
    expect(result.bindings).to.deep.equal(['bar', 1]);
  });
});

describe('Select query builder', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    stubRelationTables();

    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
    sinon.restore();
  });

  it('group by simple', () => {
    const result = sqb().groupBy('Category').from('roles').columns(['id', 'parent_id', 'slug']).toDB();
    expect(result.expression).to.equal('SELECT `id`,`parent_id`,`slug` FROM `roles` GROUP BY `Category`');
  });

  it('group by raw', () => {
    const result = sqb().groupBy(new RawQuery('DATE(`CreatedAt`)')).from('roles').columns(['id', 'parent_id', 'slug']).toDB();
    expect(result.expression).to.equal('SELECT `id`,`parent_id`,`slug` FROM `roles` GROUP BY DATE(`CreatedAt`)');
  });

  it('group by raw binds its parameters after the where values', () => {
    const result = sqb().from('roles').count('id').where('parent_id', 1).groupBy(RawQuery.create('DATE_FORMAT(`CreatedAt`, ?)', ['%Y'])).groupBy('slug').take(3).toDB();

    expect(result.expression).to.equal('SELECT COUNT(`id`) as `count` FROM `roles` WHERE `parent_id` = ? GROUP BY DATE_FORMAT(`CreatedAt`, ?),`slug` LIMIT ?');
    expect(result.bindings).to.deep.equal([1, '%Y', 3]);
  });

  it('clone() preserves group by (B18)', () => {
    const query = sqb().groupBy('Category').from('roles').columns(['id', 'parent_id', 'slug']);
    const cloned = query.clone().toDB();

    expect(cloned.expression).to.equal('SELECT `id`,`parent_id`,`slug` FROM `roles` GROUP BY `Category`');
  });

  it('wrap where date', () => {
    const result = sqb().from('roles').where(Wrapper.Date('CreatedAt'), 'abc').columns(['id', 'parent_id', 'slug']).toDB();
    expect(result.expression).to.equal('SELECT `id`,`parent_id`,`slug` FROM `roles` WHERE DATE(`CreatedAt`) = ?');
  });

  it('wrap where datetime', () => {
    const result = sqb().from('roles').where(Wrapper.DateTime('CreatedAt'), 'abc').columns(['id', 'parent_id', 'slug']).toDB();
    expect(result.expression).to.equal('SELECT `id`,`parent_id`,`slug` FROM `roles` WHERE DATETIME(`CreatedAt`) = ?');
  });

  it('wrap where three params', () => {
    const result = sqb().from('roles').where(Wrapper.DateTime('CreatedAt'), '<', 'abc').columns(['id', 'parent_id', 'slug']).toDB();
    expect(result.expression).to.equal('SELECT `id`,`parent_id`,`slug` FROM `roles` WHERE DATETIME(`CreatedAt`) < ?');
  });

  // The ON operands render source-side first, like every other join the compiler emits:
  // `roles.parent_id = recursive_cte.id`. These expectations previously spelled the same
  // predicate the other way round, and the implementation emitted a DIFFERENT predicate
  // altogether ( `roles.id = recursive_cte.parent_id` ), which walks towards ancestors and
  // returned nothing for a root row. Semantics verified end-to-end by orm-sqlite's
  // "Model should populate recursive relations".
  it('withRecursion simple', () => {
    const result = sqb().withRecursive('parent_id', 'id').from('roles').columns(['id', 'parent_id', 'slug']).toDB();
    expect(result.expression).to.equal('WITH RECURSIVE recursive_cte(`id`,`parent_id`,`slug`) AS ( SELECT `id`,`parent_id`,`slug` FROM `roles` UNION ALL SELECT `$recursive$`.`id`,`$recursive$`.`parent_id`,`$recursive$`.`slug` FROM `roles` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`id` ) SELECT * FROM recursive_cte');
  });

  it('withRecursion with where', () => {
    const result = sqb().withRecursive('parent_id', 'id').from('roles').columns(['id', 'parent_id', 'slug']).where('id', 2).toDB();
    expect(result.expression).to.equal('WITH RECURSIVE recursive_cte(`id`,`parent_id`,`slug`) AS ( SELECT `id`,`parent_id`,`slug` FROM `roles` WHERE `id` = ? UNION ALL SELECT `$recursive$`.`id`,`$recursive$`.`parent_id`,`$recursive$`.`slug` FROM `roles` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`id` ) SELECT * FROM recursive_cte');
    expect(result.bindings).to.be.an('array').to.include(2);
  });

  it('withRecursion never qualifies the CTE reference on a connection with a database', () => {
    db()!.Connections.get('sqlite')!.Options.Database = 'shop';

    const result = sqb().withRecursive('parent_id', 'id').from('roles').columns(['id', 'parent_id', 'slug']).where('id', 2).toDB();

    expect(result.expression).to.equal('WITH RECURSIVE recursive_cte(`id`,`parent_id`,`slug`) AS ( SELECT `id`,`parent_id`,`slug` FROM `roles` WHERE `id` = ? UNION ALL SELECT `$recursive$`.`id`,`$recursive$`.`parent_id`,`$recursive$`.`slug` FROM `roles` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`id` ) SELECT * FROM recursive_cte');
  });

  it('withRecursion keeps the database of the queried table in both members', () => {
    db()!.Connections.get('sqlite')!.Options.Database = 'shop';

    const result = sqb().withRecursive('parent_id', 'id').from('roles').database('shop').columns(['id', 'parent_id', 'slug']).where('id', 2).toDB();

    expect(result.expression).to.equal('WITH RECURSIVE recursive_cte(`id`,`parent_id`,`slug`) AS ( SELECT `id`,`parent_id`,`slug` FROM `shop`.`roles` WHERE `id` = ? UNION ALL SELECT `$recursive$`.`id`,`$recursive$`.`parent_id`,`$recursive$`.`slug` FROM `shop`.`roles` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`id` ) SELECT * FROM recursive_cte');
  });

  it('withRecursion without selected columns writes no column list and selects the recursing table only', () => {
    const result = sqb().withRecursive('parent_id', 'id').from('roles').where('id', 2).toDB();

    expect(result.expression).to.equal('WITH RECURSIVE recursive_cte AS ( SELECT * FROM `roles` WHERE `id` = ? UNION ALL SELECT `$recursive$`.* FROM `roles` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`id` ) SELECT * FROM recursive_cte');
  });

  it('withRecursion with an explicit * writes no column list', () => {
    const result = sqb().withRecursive('parent_id', 'id').from('roles').select('*').where('id', 2).toDB();

    expect(result.expression).to.equal('WITH RECURSIVE recursive_cte AS ( SELECT * FROM `roles` WHERE `id` = ? UNION ALL SELECT `$recursive$`.* FROM `roles` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`id` ) SELECT * FROM recursive_cte');
  });

  it('withRecursion refuses paging before compiling', () => {
    const recursive = () => sqb().withRecursive('parent_id', 'id').from('roles').where('id', 2);
    const message = 'paging (take / skip / first / selectCount / paginate) is not supported on a recursive CTE query of roles: filter the anchor rows instead';

    expect(() => recursive().take(2).toDB()).to.throw(NotSupported, message);
    expect(() => recursive().skip(1).toDB()).to.throw(NotSupported, message);
    expect(() => recursive().takeFirst().toDB()).to.throw(NotSupported, message);
    expect(() => recursive().count().takeFirst().toDB()).to.throw(NotSupported, message);
  });

  it('withRecursion refuses ordering before compiling', () => {
    const message = 'ordering (orderBy / orderByDescending / order) is not supported on a recursive CTE query of roles: sort the rows in code';

    for (const columns of [[], ['id', 'parent_id', 'slug']]) {
      const recursive = () => sqb().withRecursive('parent_id', 'id').from('roles').columns(columns).where('id', 2);

      expect(() => recursive().orderBy('id').toDB()).to.throw(NotSupported, message);
      expect(() => recursive().orderByDescending('id').toDB()).to.throw(NotSupported, message);
      expect(() => recursive().order('id', SortOrder.DESC).toDB()).to.throw(NotSupported, message);
    }
  });

  it('withRecursion refuses aggregates and grouping before compiling', () => {
    const message = 'aggregates and grouping (count / min / max / sum / avg / groupBy / having) are not supported on a recursive CTE query of roles: aggregate the rows in code';
    const recursive = () => sqb().withRecursive('parent_id', 'id').from('roles').where('id', 2);

    expect(() => recursive().count().toDB()).to.throw(NotSupported, message);
    expect(() => recursive().count('id').toDB()).to.throw(NotSupported, message);
    expect(() => recursive().min('id', 'mn').toDB()).to.throw(NotSupported, message);
    expect(() => recursive().max('id', 'mx').toDB()).to.throw(NotSupported, message);
    expect(() => recursive().sum('id', 'sm').toDB()).to.throw(NotSupported, message);
    expect(() => recursive().avg('id', 'av').toDB()).to.throw(NotSupported, message);
    expect(() => recursive().columns(['parent_id']).groupBy('parent_id').toDB()).to.throw(NotSupported, message);
  });

  it('withRecursion refuses a HAVING condition before compiling', () => {
    const descriptor = extractModelDescriptor(RelationModel2)!;
    const column = descriptor.Columns.find((c) => c.Name === 'RelationProperty')!;
    column.Aggregate = true;
    try {
      const query = RelationModel2.query().withRecursive('parent_id', 'Id').where('RelationProperty', 'foo');

      expect(() => query.toDB()).to.throw(NotSupported, `aggregates and grouping (count / min / max / sum / avg / groupBy / having) are not supported on a recursive CTE query of ${descriptor.TableName}: aggregate the rows in code`);
    } finally {
      column.Aggregate = false;
    }
  });

  it('withRecursion refuses joins before compiling', () => {
    const message = 'joins (innerJoin / leftJoin / rightJoin / fullOuterJoin / crossJoin / join, or a belongs-to populate) are not supported on a recursive CTE query of roles: load the joined rows with a query of their own';
    const recursive = () => sqb().withRecursive('parent_id', 'id').from('roles').columns(['id', 'parent_id']);
    const tags = (q: SelectQueryBuilder) => ({ joinTable: 'tags', joinTableAlias: 't', joinTableForeignKey: 'role_id', sourceTablePrimaryKey: 'id', joinTableDriver: q.Driver });

    for (const method of [JoinMethod.LEFT, JoinMethod.INNER, JoinMethod.RIGHT, JoinMethod.LEFT_OUTER, JoinMethod.RIGHT_OUTER, JoinMethod.FULL_OUTER, JoinMethod.CROSS]) {
      const q = recursive();
      expect(() => q.join(method, tags(q)).toDB(), method).to.throw(NotSupported, message);
    }
    const q = recursive();
    expect(() => q.leftJoin(tags(q)).toDB()).to.throw(NotSupported, message);
    expect(() => recursive().innerJoin(new RawQuery('`tags` ON 1 = 1')).toDB()).to.throw(NotSupported, message);
  });

  it('withRecursion refusals report paging first, then ordering, then aggregates', () => {
    const recursive = () => sqb().withRecursive('parent_id', 'id').from('roles');

    expect(() => recursive().count().orderBy('id').take(2).toDB()).to.throw(NotSupported, 'paging (take / skip / first / selectCount / paginate)');
    expect(() => recursive().count().orderBy('id').toDB()).to.throw(NotSupported, 'ordering (orderBy / orderByDescending / order)');
  });

  it('withRecursion aggregate refusal leaves aggregates and grouping of a plain query as they were', () => {
    expect(sqb().from('roles').count().toDB().expression).to.equal('SELECT COUNT(*) as `count` FROM `roles`');
    expect(sqb().from('roles').columns(['parent_id']).groupBy('parent_id').toDB().expression).to.equal('SELECT `parent_id` FROM `roles` GROUP BY `parent_id`');
  });

  it('withRecursion ordering refusal leaves a sort of a plain query as it was', () => {
    expect(sqb().from('roles').where('id', 2).orderBy('id').toDB().expression).to.equal('SELECT * FROM `roles` WHERE `id` = ? ORDER BY `id` ASC');
  });

  it('withRecursion refusal leaves paging of a plain query and the row-lock refusal as they were', () => {
    expect(sqb().from('roles').where('id', 2).take(2).skip(1).toDB().expression).to.equal('SELECT * FROM `roles` WHERE `id` = ? LIMIT ? OFFSET ?');
    expect(() => sqb().withRecursive('parent_id', 'id').from('roles').forUpdate().toDB()).to.throw(NotSupported, 'row locks are not supported on a recursive CTE query');
  });

  it('withRecursion emits no caller-written SQL', () => {
    const [, rawSql] = trackRawSql(() => sqb().withRecursive('parent_id', 'id').from('roles').columns(['id', 'parent_id', 'slug']).toDB());

    expect(rawSql).to.equal(false);
  });

  it('withRecursion compiles the same recursive query twice to the same text', () => {
    const q = sqb().withRecursive('parent_id', 'id').from('roles').columns(['id', 'parent_id', 'slug']);
    const first = q.toDB().expression;
    const second = q.toDB().expression;

    expect(second).to.equal(first);
    expect(String(second).split('INNER JOIN')).to.have.length(2);
    expect(q.JoinStatements).to.have.length(0);
  });

  it('basic select', () => {
    const result = sqb().select('*').from('users').toDB();

    expect(result.expression).to.equal('SELECT * FROM `users`');
    expect(result.bindings).to.be.an('array').that.is.empty;
  });

  it('basic select with schema', () => {
    const result = sqb().select('*').from('users').database('spine').toDB();
    expect(result.expression).to.equal('SELECT * FROM `spine`.`users`');
  });

  it('multiple selects', () => {
    const result = sqb().select('foo').select('bar').select('tar').from('users').toDB();
    expect(result.expression).to.equal('SELECT `foo`,`bar`,`tar` FROM `users`');
  });

  it('multiple selects with aliases', () => {
    const result = sqb().select('foo', 'f').select('bar', 'b').select('tar', 't').from('users').toDB();
    expect(result.expression).to.equal('SELECT `foo` as `f`,`bar` as `b`,`tar` as `t` FROM `users`');
  });

  it('multiple selects by columns', () => {
    const result = sqb().columns(['foo', 'bar', 'tar']).from('users').toDB();
    expect(result.expression).to.equal('SELECT `foo`,`bar`,`tar` FROM `users`');
  });

  it('select with limit', () => {
    const result = sqb().select('*').from('users').take(1).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` LIMIT ?');
  });

  it('select first', () => {
    const result = sqb().select('*').from('users');

    result.first();

    expect(result.toDB().expression).to.equal('SELECT * FROM `users` LIMIT ?');
    expect(result.toDB().bindings).to.be.an('array').to.include(1);
  });

  it('select with limit & skip', () => {
    const result = sqb().select('*').from('users').take(1).skip(10).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` LIMIT ? OFFSET ?');
  });

  it('select with skip', () => {
    const result = sqb().select('*').from('users').skip(10).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` LIMIT 18446744073709551615 OFFSET ?');
  });

  it('select with take & skip invalid args', () => {
    expect(() => {
      sqb().select('*').from('users').take(0);
    }).to.throw();

    expect(() => {
      sqb().select('*').from('users').skip(-1);
    }).to.throw();
  });

  it('where empty function', () => {
    const result = sqb()
      .select('*')
      .from('users')
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      .where(function (_builder: IWhereBuilder<unknown>) {})
      .toDB();

    expect(result.expression).to.eq('SELECT * FROM `users`');
  });

  it('select with order by', () => {
    const result = sqb().select('*').from('users').orderByDescending('name').toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` ORDER BY `name` DESC');
  });

  it('select with multiple order by columns', () => {
    const result = sqb().select('*').from('users').orderBy('name').orderByDescending('age').toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` ORDER BY `name` ASC, `age` DESC');
  });

  it('takes one sort object, or a list of them', () => {
    const one = sqb().select('*').from('users').order({ column: 'name', order: SortOrder.DESC }).toDB();
    expect(one.expression).to.equal('SELECT * FROM `users` ORDER BY `name` DESC');

    const many = sqb()
      .select('*')
      .from('users')
      .order([
        { column: 'name', order: SortOrder.ASC },
        { column: 'id', order: SortOrder.DESC },
      ])
      .toDB();
    expect(many.expression).to.equal('SELECT * FROM `users` ORDER BY `name` ASC, `id` DESC');
  });

  it('drops a list entry that names no column, so the next one decides the order', () => {
    // how a caller expresses "what the request asked for, then the fallback"
    const requested = { column: '  ', order: SortOrder.ASC };
    const result = sqb()
      .select('*')
      .from('users')
      .order([undefined, requested, { column: 'id', order: SortOrder.DESC }])
      .toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` ORDER BY `id` DESC');
  });

  it('does not repeat a column already ordered on', () => {
    const result = sqb()
      .select('*')
      .from('users')
      .order([
        { column: 'id', order: SortOrder.ASC },
        { column: 'id', order: SortOrder.DESC },
      ])
      .toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` ORDER BY `id` ASC');
  });

  it('takes the direction in any case, and refuses one that is neither', () => {
    const result = sqb().select('*').from('users').order({ column: 'name', order: 'asc' as SortOrder }).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` ORDER BY `name` ASC');

    expect(() => sqb().select('*').from('users').order('name', 'sideways' as SortOrder)).to.throw(InvalidArgument, /expected ASC or DESC/);
  });

  it('orders by an alias a raw select produced once the query declares it', () => {
    // RawQuery hides its aliases, so a query holding one is not validated - `orderable()` is how
    // the scope that selects them says which identifiers the query really yields.
    const declared = RelationModel.query()
      .select(new RawQuery('SUM(`value`) as `total`'))
      .orderable('total')
      .order({ column: 'total', order: SortOrder.DESC })
      .toDB() as ICompilerOutput;
    expect(declared.expression).to.match(/ORDER BY `total` DESC$/);

    expect(() =>
      RelationModel.query()
        .select(new RawQuery('SUM(`value`) as `total`'))
        .orderable('total')
        .order('nope', SortOrder.ASC)
        .toDB(),
    ).to.throw(InvalidArgument, /Cannot order by nope/);
  });

  it('order by a column of a to-many relation is refused - it would leave the page as it was', () => {
    expect(() => RelationModel3.all().order('Models.RelationProperty', SortOrder.ASC)).to.throw(InvalidArgument, /not a to-one relation/);
  });

  it('order() appends instead of overwriting', () => {
    const result = sqb().select('*').from('users').order('name', SortOrder.ASC).order('age', SortOrder.DESC).toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` ORDER BY `name` ASC, `age` DESC');
  });

  it('select distinct', () => {
    const result = sqb().select('bar').from('users').distinct().toDB();
    expect(result.expression).to.equal('SELECT DISTINCT `bar` FROM `users`');
  });

  it('select distinct column check', () => {
    expect(() => {
      sqb().from('users').distinct();
    }).to.throw();

    expect(() => {
      sqb().select('*').from('users').distinct();
    }).to.throw();
  });

  it('select min', () => {
    let result = sqb().min('age').from('users').toDB().expression;
    expect(result).to.equal('SELECT MIN(`age`) FROM `users`');

    result = sqb().min('age', 'a').from('users').toDB().expression;
    expect(result).to.equal('SELECT MIN(`age`) as `a` FROM `users`');
  });

  it('select max', () => {
    let result = sqb().max('age').from('users').toDB().expression;
    expect(result).to.equal('SELECT MAX(`age`) FROM `users`');

    result = sqb().max('age', 'a').from('users').toDB().expression;
    expect(result).to.equal('SELECT MAX(`age`) as `a` FROM `users`');
  });

  it('select count', () => {
    // @ts-ignore - Test uses legacy approach to test SQL generation
    let result = sqb().count('age').from('users').toDB().expression;
    expect(result).to.equal('SELECT COUNT(`age`) as `count` FROM `users`');

    // @ts-ignore - Test uses legacy approach to test SQL generation
    result = sqb().count('age', 'a').from('users').toDB().expression;
    expect(result).to.equal('SELECT COUNT(`age`) as `a` FROM `users`');
  });

  it('select sum', () => {
    let result = sqb().sum('age').from('users').toDB().expression;
    expect(result).to.equal('SELECT SUM(`age`) FROM `users`');

    result = sqb().sum('age', 'a').from('users').toDB().expression;
    expect(result).to.equal('SELECT SUM(`age`) as `a` FROM `users`');
  });

  it('qualifies an aggregate column with the table alias', () => {
    expect(sqb().from('users', 'u').sum('age').toDB().expression).to.equal('SELECT SUM(`u`.`age`) FROM `users` as `u`');
    expect(sqb().from('users', 'u').min('age', 'a').toDB().expression).to.equal('SELECT MIN(`u`.`age`) as `a` FROM `users` as `u`');
  });

  it('select avg', () => {
    let result = sqb().avg('age').from('users').toDB().expression;
    expect(result).to.equal('SELECT AVG(`age`) FROM `users`');

    result = sqb().avg('age', 'a').from('users').toDB().expression;
    expect(result).to.equal('SELECT AVG(`age`) as `a` FROM `users`');
  });

  it('select raw', () => {
    const result = sqb().select(RawQuery.create('LENGTH(`name`) as `len`')).select('bar', 'b').from('users').toDB().expression;
    expect(result).to.equal('SELECT LENGTH(`name`) as `len`,`bar` as `b` FROM `users`');
  });

  it('select raw keeps its bindings, ahead of the where bindings', () => {
    const result = sqb()
      .select(RawQuery.create('CASE WHEN `owner` = ? THEN 1 ELSE 0 END AS `a`', ['u1']))
      .select(RawQuery.create('CASE WHEN `team` IN (?, ?) THEN 1 ELSE 0 END AS `b`', ['t1', 't2']))
      .select('bar')
      .from('users')
      .where('email', 'spine@spine.pl')
      .toDB();

    expect(result.expression).to.equal('SELECT CASE WHEN `owner` = ? THEN 1 ELSE 0 END AS `a`,CASE WHEN `team` IN (?, ?) THEN 1 ELSE 0 END AS `b`,`bar` FROM `users` WHERE `email` = ?');
    expect(result.bindings).to.deep.equal(['u1', 't1', 't2', 'spine@spine.pl']);
  });

  it('a sub-query keeps the bindings of its raw select columns', () => {
    const sub = sqb().select(RawQuery.create('? AS `x`', ['marker'])).from('comments').where('email', 'spine@spine.pl');
    const result = sqb().select('*').from('users').whereExist(sub as ISelectQueryBuilder<ModelBase<unknown>>).toDB();

    expect(result.expression).to.equal('SELECT * FROM `users` WHERE EXISTS ( SELECT ? AS `x` FROM `comments` WHERE `email` = ? )');
    expect(result.bindings).to.deep.equal(['marker', 'spine@spine.pl']);
  });

  it('select function with * column', () => {
    // @ts-ignore - Test uses legacy approach to test SQL generation
    const result = sqb().from('users').count('*').toDB().expression;
    expect(result).to.equal('SELECT COUNT(*) as `count` FROM `users`');
  });
});

describe('insert query builder', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');

    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('simple insert', () => {
    const result = iqb()
      .into('users')
      .values({
        id: 1,
        active: true,
        email: 'spine@spine.pl',
      })
      .toDB();

    expect(result.expression).to.equal('INSERT INTO `users` (`id`,`active`,`email`) VALUES (?,?,?)');
    expect(result.bindings).to.be.an('array').to.include.members([1, 1, 'spine@spine.pl']);
  });

  it('insert with default values', () => {
    const result = iqb()
      .into('users')
      .values({
        id: 1,
        active: undefined,
        email: 'spine@spine.pl',
      })
      .toDB();

    expect(result.expression).to.equal('INSERT INTO `users` (`id`,`active`,`email`) VALUES (?,DEFAULT,?)');
    expect(result.bindings).to.be.an('array').to.include.members([1, 'spine@spine.pl']);
  });

  it('insert multiple values', () => {
    const vals = [
      {
        id: 1,
        active: undefined,
        email: 'spine@spine.pl',
      },
      {
        id: 2,
        active: true,
        email: 'spine2@spine.pl',
      },
    ];
    const result = iqb().into('users').values(vals).toDB();

    expect(result.expression).to.equal('INSERT INTO `users` (`id`,`active`,`email`) VALUES (?,DEFAULT,?),(?,?,?)');
    expect(result.bindings).to.be.an('array').to.include.members([1, 'spine@spine.pl', 2, 1, 'spine2@spine.pl']);
  });

  /**
   * The read counterpart of `forceColumn`, for `beforeQueryExecution` hooks that need to
   * inspect what is about to be written — rbac's `rbacCreate` is the motivating caller.
   */
  describe('getColumnValues', () => {
    it('reads one column off every row, in row order', () => {
      const q = iqb()
        .into('users')
        .values([
          { id: 1, active: true, email: 'a@spine.pl' },
          { id: 2, active: false, email: 'b@spine.pl' },
        ]);

      expect((q as any).getColumnValues('email')).to.eql(['a@spine.pl', 'b@spine.pl']);
      expect((q as any).getColumnValues('id')).to.eql([1, 2]);
    });

    it('returns nothing for a column the payload does not carry', () => {
      const q = iqb().into('users').values({ id: 1, email: 'a@spine.pl' });

      expect((q as any).getColumnValues('nope')).to.eql([]);
    });

    it('sees a value stamped by forceColumn', () => {
      const q = iqb()
        .into('users')
        .values([{ id: 1, email: 'a@spine.pl' }, { id: 2, email: 'b@spine.pl' }]);

      (q as any).forceColumn('owner_id', 7);

      expect((q as any).getColumnValues('owner_id')).to.eql([7, 7]);
    });
  });

  it('insert with ignore', () => {
    const result = iqb()
      .into('users')
      .values({
        id: 1,
        active: true,
        email: 'spine@spine.pl',
      })
      .orIgnore()
      .toDB();

    expect(result.expression).to.equal('INSERT IGNORE INTO `users` (`id`,`active`,`email`) VALUES (?,?,?)');
    expect(result.bindings).to.be.an('array').to.include.members([1, 1, 'spine@spine.pl', 'spine@spine.pl', 1]);
  });

  it('insert with on duplicate', () => {
    const result = iqb()
      .into('users')
      .values({
        id: 1,
        active: true,
        email: 'spine@spine.pl',
      })
      .onDuplicate('id')
      .update(['email', 'active'])
      .toDB() as ICompilerOutput;

    // update values reference the incoming row via VALUES(col) instead of
    // re-binding a specific row's values (B13)
    expect(result.expression).to.equal('INSERT INTO `users` (`id`,`active`,`email`) VALUES (?,?,?) ON DUPLICATE KEY UPDATE `email` = VALUES(`email`),`active` = VALUES(`active`)');
    expect(result.bindings).to.be.an('array').that.has.lengthOf(3);
    expect(result.bindings).to.include.members([1, 'spine@spine.pl']);
  });

  it('on duplicate without update() compiles as update([])', () => {
    const insert = () => iqb().into('users').values({ id: 1, active: true, email: 'spine@spine.pl' });
    const result = insert().onDuplicate('id').toDB() as ICompilerOutput;

    expect(result).to.deep.equal(insert().onDuplicate('id').update([]).toDB());
    expect(result.expression).to.equal('INSERT INTO `users` (`id`,`active`,`email`) VALUES (?,?,?) ON DUPLICATE KEY UPDATE `id` = `id`');
    expect(result.bindings).to.deep.equal([1, 1, 'spine@spine.pl']);
  });

  it('multi row insert with on duplicate updates each row from its own values (B13)', () => {
    const result = iqb()
      .into('users')
      .values([
        { id: 1, active: true, email: 'a@spine.pl' },
        { id: 2, active: false, email: 'b@spine.pl' },
      ])
      .onDuplicate('id')
      .update(['email', 'active'])
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('INSERT INTO `users` (`id`,`active`,`email`) VALUES (?,?,?),(?,?,?) ON DUPLICATE KEY UPDATE `email` = VALUES(`email`),`active` = VALUES(`active`)');

    // only the 6 inserted values are bound - no row-0 values leak into the update
    expect(result.bindings).to.be.an('array').that.has.lengthOf(6);
    expect(result.bindings).to.include.members(['a@spine.pl', 'b@spine.pl']);
  });

  it('on duplicate with a RawQuery column keeps bindings flat (B13)', () => {
    const result = iqb()
      .into('users')
      .values({ id: 1, active: true, email: 'spine@spine.pl' })
      .onDuplicate('id')
      .update([RawQuery.create('`counter` = `counter` + ?', [5])])
      .toDB() as ICompilerOutput;

    expect(result.expression).to.equal('INSERT INTO `users` (`id`,`active`,`email`) VALUES (?,?,?) ON DUPLICATE KEY UPDATE `counter` = `counter` + ?');

    // raw bindings are spread into the flat array, not nested as an array element
    expect(result.bindings).to.be.an('array').that.has.lengthOf(4);
    expect(result.bindings![3]).to.equal(5);
  });

  it('returning() throws NotSupported on a driver that cannot honour it', () => {
    // Silently storing the columns and doing nothing is how this API was a no-op on
    // MySQL and MSSQL for years (I3).
    expect(() => iqb().into('users').values({ Name: 'a' }).returning(['Id'])).to.throw(/does not support RETURNING/);
  });
});

describe('schema building', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');

    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('creates a table in one statement', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('Id').notNull().primaryKey().autoIncrement();
        table.string('Name').notNull();
      })
      .toDB() as ICompilerOutput[];

    expect(result).to.have.length(1);
    expect('trackHistory' in TableQueryBuilder.prototype).to.eq(false);
  });

  it('should drop table', () => {
    const result = schqb().dropTable('users').toDB();
    expect(result.expression).to.eq('DROP TABLE `users`');
  });

  it('should drop table with schema', () => {
    const result = schqb().dropTable('users', 'test').toDB();
    expect(result.expression).to.eq('DROP TABLE `test`.`users`');
  });

  it('should drop table if exists', () => {
    const result = schqb().dropTable('users', 'test').ifExists().toDB();
    expect(result.expression).to.eq('DROP TABLE IF EXISTS `test`.`users`');
  });

  it('should create database', () => {
    const result = schqb().createDatabase('yourscreen-db').toDB();
    expect(result.expression).to.eq('CREATE DATABASE `yourscreen-db`');
  });

  it('should create database if not exists with charset and collation', () => {
    const result = schqb().createDatabase('yourscreen-db').ifNotExists().charset('utf8mb4').collation('utf8mb4_unicode_ci').toDB();
    expect(result.expression).to.eq('CREATE DATABASE IF NOT EXISTS `yourscreen-db` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
  });

  it('should create database with callback', () => {
    const result = schqb()
      .createDatabase('yourscreen-db', (db) => {
        db.ifNotExists().charset('utf8mb4');
      })
      .toDB();
    expect(result.expression).to.eq('CREATE DATABASE IF NOT EXISTS `yourscreen-db` CHARACTER SET utf8mb4');
  });

  it('should reject invalid charset name', () => {
    expect(() => schqb().createDatabase('db').charset("utf8mb4' ; DROP DATABASE x --").toDB()).to.throw();
  });

  it('should drop database', () => {
    const result = schqb().dropDatabase('yourscreen-db').toDB();
    expect(result.expression).to.eq('DROP DATABASE `yourscreen-db`');
  });

  it('should drop database if exists', () => {
    const result = schqb().dropDatabase('yourscreen-db').ifExists().toDB();
    expect(result.expression).to.eq('DROP DATABASE IF EXISTS `yourscreen-db`');
  });

  it('table with one foreigk key', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('foo').notNull().primaryKey().autoIncrement();
        table.foreignKey('parent_id').references('group', 'id').onDelete(ReferentialAction.Cascade).onUpdate(ReferentialAction.Cascade);
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.eq('CREATE TABLE `users` (`foo` INT NOT NULL AUTO_INCREMENT ,PRIMARY KEY (`foo`) ,FOREIGN KEY (`parent_id`) REFERENCES `group`(`id`) ON DELETE CASCADE ON UPDATE CASCADE)');
  });

  it('table with default referential action', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('foo').notNull().primaryKey().autoIncrement();
        table.foreignKey('parent_id').references('group', 'id');
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.eq('CREATE TABLE `users` (`foo` INT NOT NULL AUTO_INCREMENT ,PRIMARY KEY (`foo`) ,FOREIGN KEY (`parent_id`) REFERENCES `group`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION)');
  });

  it('column with one primary keys', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('foo').notNull().primaryKey().autoIncrement();
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.equal('CREATE TABLE `users` (`foo` INT NOT NULL AUTO_INCREMENT ,PRIMARY KEY (`foo`) )');
  });

  it('column with multiple primary keys', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('foo').notNull().primaryKey().autoIncrement();
        table.int('bar').notNull().primaryKey().autoIncrement();
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.equal('CREATE TABLE `users` (`foo` INT NOT NULL AUTO_INCREMENT,`bar` INT NOT NULL AUTO_INCREMENT ,PRIMARY KEY (`foo`,`bar`) )');
  });

  it('column with charset', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.string('foo').charset('utf8');
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain("`foo` VARCHAR(255) CHARACTER SET 'utf8'");
  });

  it('column with collation', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.string('foo').collation('utf8_bin');
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain("`foo` VARCHAR(255) COLLATE 'utf8_bin'");
  });

  it('column with default', () => {
    let result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('foo').unsigned().default().value(1);
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.eq('CREATE TABLE `users` (`foo` INT UNSIGNED DEFAULT 1  )');

    result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.string('foo').default().value('abc');
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.eq("CREATE TABLE `users` (`foo` VARCHAR(255) DEFAULT 'abc'  )");

    result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.timestamp('foo').default().raw(RawQuery.create('CURRENT_TIMESTAMP'));
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain('`foo` TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP');

    result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.timestamp('foo').default().date();
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain('`foo` TIMESTAMP(3) DEFAULT (CURRENT_DATE())');

    result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.timestamp('foo').default().dateTime();
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.eq('CREATE TABLE `users` (`foo` TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3)  )');
  });

  it('create index', () => {
    const result = inqb().table('metadata').unique().name('metadata_owners_idx').columns(['OwnerId', 'Key']).toDB();
    expect(result.expression).to.contain('CREATE UNIQUE INDEX `metadata_owners_idx` ON `metadata` (`OwnerId`,`Key`)');
  });

  it('column with auto increment', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('foo').unsigned().autoIncrement();
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain('`foo` INT UNSIGNED AUTO_INCREMENT');
  });

  it('column with unsigned', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('foo').unsigned();
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain('`foo` INT UNSIGNED');
  });

  it('column with comment', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.text('foo').comment('spine comment');
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain("COMMENT 'spine comment'");
  });

  it('column with not null', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.text('foo').notNull();
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain('`foo` TEXT NOT NULL');
  });

  it('create temporary table', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('foo').notNull().primaryKey().autoIncrement();
        table.int('bar').notNull().primaryKey().autoIncrement();
        table.temporary();
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.equal('CREATE TEMPORARY TABLE `users` (`foo` INT NOT NULL AUTO_INCREMENT,`bar` INT NOT NULL AUTO_INCREMENT ,PRIMARY KEY (`foo`,`bar`) )');
  });

  it('Clone table shallow', () => {
    const result = schqb()
      .cloneTable((table) => {
        table.shallowClone('test', 'cloneTest');
      })
      .toDB();

    expect(result.length).to.eq(1);
    expect(result[0].expression).to.equal('CREATE TABLE `cloneTest` LIKE `test`');
  });

  it('Clone table deep', () => {
    const result = schqb()
      .cloneTable((table) => {
        table.deepClone('test', 'cloneTest');
      })
      .toDB();

    expect(result.length).to.eq(2);
    expect(result[0].expression).to.equal('CREATE TABLE `cloneTest` LIKE `test`');
    expect(result[1].expression).to.equal('INSERT INTO `cloneTest` SELECT * FROM `test`');
  });

  it('Clone table deep with filter', () => {
    const result = schqb()
      .cloneTable((table) => {
        table.deepClone('test', 'cloneTest', (query) => {
          query.where('id', '>', 10);
        });
      })
      .toDB();

    expect(result.length).to.eq(2);
    expect(result[0].expression).to.equal('CREATE TABLE `cloneTest` LIKE `test`');
    expect(result[1].expression).to.equal('INSERT INTO `cloneTest` SELECT * FROM `test` WHERE `id` > ?');
    expect(result[1].bindings![0]).to.equal(10);
  });

  it('Should drop column', () => {
    const result = schqb()
      .alterTable('test', (table) => {
        table.dropColumn('Id');
      })
      .toDB();

    expect(result.length).to.eq(1);
    expect(result[0].expression).to.equal('ALTER TABLE `test` DROP COLUMN `Id`');
  });

  it('Should rename table', () => {
    const result = schqb()
      .alterTable('test', (table) => {
        table.rename('test_new');
      })
      .toDB();

    expect(result.length).to.eq(1);
    expect(result[0].expression).to.equal('ALTER TABLE `test` RENAME TO `test_new`');
  });

  it('Should add multiple columns', () => {
    const result = schqb()
      .alterTable('test', (table) => {
        table.int('Id2').after('Id');
        table.int('Id3').after('Id2');
      })
      .toDB();

    expect(result.length).to.eq(2);
    expect(result[0].expression).to.equal('ALTER TABLE `test` ADD `Id2` INT AFTER `Id`');
    expect(result[1].expression).to.equal('ALTER TABLE `test` ADD `Id3` INT AFTER `Id2`');
  });

  it('Should modify column', () => {
    const result = schqb()
      .alterTable('test', (table) => {
        table.string('Id2', 255).modify();
      })
      .toDB();

    expect(result.length).to.eq(1);
    expect(result[0].expression).to.equal('ALTER TABLE `test` MODIFY `Id2` VARCHAR(255)');
  });

  it('Should widen an enum column via MODIFY (queue Status migration)', () => {
    // Mirrors @spinajs/queue's Queue_2026_07_17_00_00_00 migration exactly - it
    // replicates the SAME alterTable(...) builder call the migration emits and
    // compiles THAT (not the migration's up(), which needs a live DB). Proves the
    // MySQL dialect widens the enum while restating NOT NULL + DEFAULT, which
    // MySQL's MODIFY would otherwise drop.
    const result = schqb()
      .alterTable('queue_jobs', (table) => {
        // `.default().value('created')` returns the column builder (no `.modify()`),
        // so `.modify()` is called on the column itself, separately.
        const status = table.enum('Status', ['error', 'success', 'created', 'executing', 'retrying', 'dead']).notNull();
        status.default().value('created');
        status.modify();
      })
      .toDB();

    expect(result.length).to.eq(1);
    expect(result[0].expression).to.equal(
      "ALTER TABLE `queue_jobs` MODIFY `Status` ENUM('error','success','created','executing','retrying','dead') NOT NULL DEFAULT 'created'",
    );
  });

  it('Should skip alter column that compiles to nothing', () => {
    // a compiler whose hook returns null must produce no statement at all,
    // not a dangling "ALTER TABLE `test`"
    const result = schqb()
      .alterTable('test', (table) => {
        table.string('Id2', 255).modify();
      })
      .toDB();

    expect(result.every((r) => (r.expression ?? '').trim().length > 0)).to.be.true;
    expect(result.every((r) => !/^ALTER TABLE `\w+`\s*$/.test(r.expression ?? ''))).to.be.true;
  });

  it('Should rename table after the column changes, which name the old table', () => {
    const result = schqb()
      .alterTable('test', (table) => {
        table.rename('test_new');
        table.dropColumn('Id');
        table.int('Counter');
        table.string('Id2').rename('Id3');
      })
      .toDB();

    expect(result.map((x) => x.expression!.trim())).to.deep.equal([
      'ALTER TABLE `test` DROP COLUMN `Id`',
      'ALTER TABLE `test` ADD `Counter` INT',
      'ALTER TABLE `test` RENAME COLUMN `Id2` TO `Id3`',
      'ALTER TABLE `test` RENAME TO `test_new`',
    ]);
  });

  it('Should rename column', () => {
    const result = schqb()
      .alterTable('test', (table) => {
        table.string('Id2').rename('Id3');
      })
      .toDB();

    expect(result.length).to.eq(1);
    expect(result[0].expression).to.equal('ALTER TABLE `test` RENAME COLUMN `Id2` TO `Id3`');
  });

  it('Should emit no statement when alter column hook compiles to nothing', () => {
    // a dialect may legitimately skip an alteration by returning null from its hook.
    // the alter table compiler must drop it entirely - emitting it anyway would
    // yield a dangling "ALTER TABLE `test`", which is invalid SQL.
    class NullModifyAlterColumnQueryCompiler extends SqlAlterColumnQueryCompiler {
      protected _modify(): string | null {
        return null;
      }
    }

    const connection = db()!.Connections.get('sqlite')!;
    connection.Container.register(NullModifyAlterColumnQueryCompiler).as(AlterColumnQueryCompiler);

    const result = connection.Container.resolve(SchemaQueryBuilder, [connection])
      .alterTable('test', (table) => {
        table.string('Id2', 255).modify();
      })
      .toDB();

    expect(result.length).to.eq(0);
    expect(result.map((r: ICompilerOutput) => r.expression)).to.not.include('ALTER TABLE `test` ');
  });

  it('Should emit a standalone alter column statement without the ALTER TABLE prefix', () => {
    // some dialects cannot express an alteration as a suffix of `ALTER TABLE x`
    // eg. MSSQL renames a column with a complete `EXEC sp_rename ...` statement.
    class StandaloneRenameAlterColumnQueryCompiler extends SqlAlterColumnQueryCompiler {
      protected _rename(): string | null {
        return `EXEC sp_rename '[dbo].[test].[${this.builder.OldName}]', '${this.builder.Name}', 'COLUMN'`;
      }

      public get IsStandaloneStatement(): boolean {
        return true;
      }
    }

    const connection = db()!.Connections.get('sqlite')!;
    connection.Container.register(StandaloneRenameAlterColumnQueryCompiler).as(AlterColumnQueryCompiler);

    const result = connection.Container.resolve(SchemaQueryBuilder, [connection])
      .alterTable('test', (table) => {
        table.string('Id2').rename('Id3');
      })
      .toDB();

    expect(result.length).to.eq(1);
    expect(result[0].expression).to.equal(`EXEC sp_rename '[dbo].[test].[Id2]', 'Id3', 'COLUMN'`);
    expect(result[0].expression).to.not.match(/ALTER TABLE/);
  });

  it('column types', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.smallint('foo');
        table.tinyint('foo');
        table.mediumint('foo');
        table.int('foo');
        table.bigint('foo');
        table.tinytext('foo');
        table.mediumtext('foo');
        table.longtext('foo');
        table.text('foo');
        table.string('foo');
        table.float('foo');
        table.decimal('foo');
        table.boolean('foo');
        table.bit('foo');
        table.double('foo');
        table.date('foo');
        table.time('foo');
        table.dateTime('foo');
        table.timestamp('foo');
        table.json('foo');
        table.set('foo', ['bar', 'baz']);
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain('`foo` SMALLINT');
    expect(result[0].expression).to.contain('`foo` TINYINT');
    expect(result[0].expression).to.contain('`foo` INT');
    expect(result[0].expression).to.contain('`foo` BIGINT');
    expect(result[0].expression).to.contain('`foo` TINYTEXT');
    expect(result[0].expression).to.contain('`foo` MEDIUMTEXT');
    expect(result[0].expression).to.contain('`foo` LONGTEXT');
    expect(result[0].expression).to.contain('`foo` LONGTEXT');
    expect(result[0].expression).to.contain('`foo` TEXT');
    expect(result[0].expression).to.contain('`foo` VARCHAR(255)'); // string
    expect(result[0].expression).to.contain('`foo` FLOAT(8,2)');
    expect(result[0].expression).to.contain('`foo` DECIMAL(8,2)');
    expect(result[0].expression).to.contain('`foo` BOOLEAN'); // boolean
    expect(result[0].expression).to.contain('`foo` BIT');
    expect(result[0].expression).to.contain('`foo` DOUBLE(8,2)');
    expect(result[0].expression).to.contain('`foo` DATE');
    expect(result[0].expression).to.contain('`foo` TIME');
    expect(result[0].expression).to.contain('`foo` DATETIME(3)');
    expect(result[0].expression).to.contain('`foo` TIMESTAMP(3)');
    expect(result[0].expression).to.contain('`foo` JSON');
    expect(result[0].expression).to.contain("`foo` SET('bar','baz')");
  });

  it('Should execute raw SQL statement', () => {
    const result = schqb().raw('CREATE INDEX idx_name ON users (name)').toDB();
    expect(result.expression).to.equal('CREATE INDEX idx_name ON users (name)');
    expect(result.bindings).to.be.an('array').that.is.empty;
  });

  it('Should execute raw SQL statement with bindings', () => {
    const result = schqb().raw('ALTER TABLE users ADD COLUMN email VARCHAR(?)', [255]).toDB();
    expect(result.expression).to.equal('ALTER TABLE users ADD COLUMN email VARCHAR(?)');
    expect(result.bindings).to.be.an('array').to.include.members([255]);
  });

  it('Should execute raw SQL statement with RawQuery instance', () => {
    const rawQuery = RawQuery.create('DROP INDEX idx_name ON users');
    const result = schqb().raw(rawQuery).toDB();
    expect(result.expression).to.equal('DROP INDEX idx_name ON users');
    expect(result.bindings).to.be.an('array').that.is.empty;
  });

  it('Should execute raw SQL statement with RawQuery instance and bindings', () => {
    const rawQuery = RawQuery.create('CREATE INDEX ? ON users (?)', ['idx_email', 'email']);
    const result = schqb().raw(rawQuery).toDB();
    expect(result.expression).to.equal('CREATE INDEX ? ON users (?)');
    expect(result.bindings).to.be.an('array').to.include.members(['idx_email', 'email']);
  });

  it('binary column emits BINARY(n) with closing paren', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.binary('foo', 16);
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain('`foo` BINARY(16)');
  });

  it('uuid column emits BINARY(16) to match the UuidConverter ( B15b )', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.uuid('guid');
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain('`guid` BINARY(16)');
  });

  it('SqlQueryCompiler rejects a null builder', () => {
    const container = db()!.Connections.get('sqlite')!.Container;
    expect(() => new SqlSelectQueryCompiler(container, null as any)).to.throw(InvalidArgument);
  });
});

describe('Identifier escaping ( A3 )', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('escapes a backtick in a column name by doubling it', () => {
    const result = sqb().select('a`b').from('users').toDB();
    expect(result.expression).to.equal('SELECT `a``b` FROM `users`');
  });

  it('escapes a backtick in a table name by doubling it', () => {
    const result = sqb().select('*').from('ta`ble').toDB();
    expect(result.expression).to.equal('SELECT * FROM `ta``ble`');
  });

  it('escapes a backtick in a table alias by doubling it', () => {
    const result = sqb().select('*').from('users', 'a`lias').toDB();
    expect(result.expression).to.equal('SELECT `a``lias`.* FROM `users` as `a``lias`');
  });

  it('escapes a backtick in an ORDER BY column - it cannot break out of the identifier', () => {
    const result = sqb().select('*').from('users').orderBy('na`me').toDB();
    expect(result.expression).to.equal('SELECT * FROM `users` ORDER BY `na``me` ASC');
  });

  it('backtick-quotes foreign key DDL, escaping embedded backticks', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.int('foo').notNull().primaryKey().autoIncrement();
        table.foreignKey('par`ent_id').references('gr`oup', 'id').onDelete(ReferentialAction.Cascade).onUpdate(ReferentialAction.Cascade);
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain('FOREIGN KEY (`par``ent_id`) REFERENCES `gr``oup`(`id`)');
  });

  it('quotes each part of a schema-qualified foreign key reference separately', () => {
    const result = schqb()
      .createTable('localisation_unavailability', (table: TableQueryBuilder) => {
        table.int('localisation_id').notNull();
        table.foreignKey('localisation_id').references('inwentaryzacja.inw_lokalizacje', 'id');
      })
      .toDB() as ICompilerOutput[];

    // `schema`.`table`, NOT `schema.table` - the latter is a single identifier and
    // MySQL fails with "Failed to open the referenced table"
    expect(result[0].expression).to.contain('REFERENCES `inwentaryzacja`.`inw_lokalizacje`(`id`)');
  });

  it('escapes single quotes in a SET member string literal', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.set('foo', ["ba'r", 'baz']);
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain("`foo` SET('ba''r','baz')");
  });

  it('escapes single quotes in a COMMENT string literal', () => {
    const result = schqb()
      .createTable('users', (table: TableQueryBuilder) => {
        table.text('foo').comment("it's a comment");
      })
      .toDB() as ICompilerOutput[];

    expect(result[0].expression).to.contain("COMMENT 'it''s a comment'");
  });

  it('regression: a normal-identifier query stays byte-identical', () => {
    const result = sqb().select('*').from('users', 'u').toDB();
    expect(result.expression).to.equal('SELECT `u`.* FROM `users` as `u`');
  });
});

describe('SqlDatetimeValueConverter', () => {
  it('toDB(undefined) should return null, not the epoch ( B16a )', () => {
    const converter = new SqlDatetimeValueConverter();
    expect(converter.toDB(undefined, null as any, null as any)).to.be.null;
  });

  it('toDB(null) should return null ( B16a )', () => {
    const converter = new SqlDatetimeValueConverter();
    expect(converter.toDB(null, null as any, null as any)).to.be.null;
  });
});

describe('Query builder execution ( F1 )', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('then() propagates the callback return value down the chain (B9)', async () => {
    const result = await sqb()
      .select('*')
      .from('users')
      .then(() => 'transformed');

    expect(result).to.equal('transformed');
  });

  it('execute() runs the query once no matter how many times it is awaited', async () => {
    const query = sqb().select('*').from('users');
    const spy = sinon.spy(query.Driver, 'execute');

    await query;
    await query;
    await query.execute();

    expect(spy.calledOnce).to.be.true;
  });

  it('runs a multi-statement query in order, each after the previous one finished', async () => {
    const log: string[] = [];
    sinon.stub(FakeSqliteDriver.prototype, 'executeOnDb').callsFake(async (stmt: string | object) => {
      const expression = stmt as string;
      log.push(`start ${expression}`);
      await new Promise((r) => setTimeout(r, expression.includes('first') ? 20 : 0));
      log.push(`end ${expression}`);
      return [];
    });

    const query = sqb().select('*').from('users');
    sinon.stub(query, 'toDB').returns([{ expression: 'first', bindings: [] }, { expression: 'second', bindings: [] }] as any);
    await query.Driver.execute(query);

    expect(log).to.deep.equal(['start first', 'end first', 'start second', 'end second']);
  });

  it('does not mutate the middleware array during execution (B8)', async () => {
    // the middleware pipeline is only walked when the builder hydrates models,
    // so the query has to be model-bound and the driver has to return rows.
    sinon.stub(FakeSqliteDriver.prototype, 'executeOnDb').resolves([{ Id: 1 }]);

    const connection = db()!.Connections.get('sqlite')!;
    const query = connection.Container.resolve(SelectQueryBuilder, [connection, Model1]) as SelectQueryBuilder<Model1[]>;
    query.select('*').from('TestTable1');

    query.attachMiddleware(fakeMiddleware('a'));
    query.attachMiddleware(fakeMiddleware('b'));

    const before = [...query.Middlewares];
    await query.execute();

    expect(query.Middlewares).to.deep.equal(before);
    expect(query.Middlewares.map((m) => (m as { name?: string }).name)).to.deep.equal(['a', 'b']);
  });

  it('toDB() is idempotent (B19)', () => {
    const query = QueryRelationModel.where('Id', 1).populate('Many') as any;

    const first = query.toDB();
    const middlewaresAfterFirstCompile = query.Middlewares.length;
    const second = query.toDB();

    expect(second).to.deep.equal(first);
    expect(query.Middlewares.length).to.equal(middlewaresAfterFirstCompile);
  });
});

