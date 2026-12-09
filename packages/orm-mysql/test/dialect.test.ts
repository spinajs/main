import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { IDriverOptions, IdentifierQuoter, InSetStatement, SchemaQueryBuilder, WhereBoolean } from '@spinajs/orm';
import '@spinajs/log';

import { MySqlOrmDriver } from '../src/index.js';
import { MySqlInSetStatement } from '../src/statements.js';

/**
 * MySQL's side of the dialect contract.
 *
 * No database: resolving the driver registers its dialect classes into its own
 * container, and a statement can be built and inspected without anything to run it
 * against. That is deliberate — this suite has to run in CI, where the MySQL
 * container the rest of the package's tests need is not always up.
 */
describe('mysql dialect', function () {
  this.timeout(15000);

  let driver: MySqlOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(MySqlOrmDriver, [{ Name: 'mysql-dialect-test', Driver: 'orm-driver-mysql' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('qualifies a joined table with the database of its connection', async () => {
    const options: IDriverOptions = { Name: 'mysql-join', Driver: 'orm-driver-mysql', Database: 'archive' };
    const joined = await DI.resolve(MySqlOrmDriver, [options]);
    const result = joined
      .select()
      .select('*')
      .from('users')
      .leftJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: joined })
      .toDB();

    expect(result.expression).to.eq('SELECT `$users$`.* FROM `users` as `$users$` LEFT JOIN `archive`.`adresses` as `adresses` ON `$users$`.`id` = `adresses`.`addressId`');
  });

  /**
   * The MySQL dialect is registered by THIS driver now. It used to live in the shared
   * `SqlDriver`, which meant every other driver inherited MySQL's SQL under neutral
   * class names — `FIND_IN_SET` reaching SQLite is how that was found.
   */
  it('registers its own dialect classes', () => {
    for (const abstraction of ['OnDuplicateQueryCompiler', 'ColumnQueryCompiler', 'AlterColumnQueryCompiler', 'EventQueryCompiler', 'LimitQueryCompiler', 'TableCloneQueryCompiler']) {
      expect(driver.Container.hasRegistered(abstraction), `${abstraction} must be registered by the mysql driver itself`).to.eq(true);
    }
  });

  it('quotes with backticks', () => {
    const quoter = driver.Container.resolve<IdentifierQuoter>(IdentifierQuoter);

    expect(quoter.quote('Role')).to.eq('`Role`');
  });

  it('quotes the column alterTable() drops', () => {
    const schema = driver.Container.resolve(SchemaQueryBuilder, [driver]);

    expect(schema.alterTable('users', (table) => table.dropColumn('Role')).toDB()).to.deep.eq([{ bindings: [], expression: 'ALTER TABLE `users` DROP COLUMN `Role`' }]);
  });

  it('locks a table with a locking read of every row', async () => {
    const sent: string[] = [];
    driver.executeOnDb = (stmt: string) => (sent.push(stmt), Promise.resolve([]));
    // a transaction context in scope is all assertInTransaction() checks
    await driver['TransactionStorage'].run({ depth: 0 }, () => driver.lockTableShared('users'));

    expect(sent).to.deep.eq(['SELECT COUNT(*) FROM `users` FOR UPDATE']);
  });

  it('refuses lockTableShared outside a transaction', async () => {
    const err = await driver.lockTableShared('users').then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).to.be.instanceOf(InvalidOperation);
    expect((err as Error).message).to.eq('lockTableShared must run inside a transaction');
  });

  describe('recursive CTE', () => {
    const tree = () => driver.select().from('categories').columns(['Id', 'parent_id']).withRecursive('parent_id', 'Id');

    it('refuses distinct(), which MySQL forbids in the recursive member', () => {
      expect(() => tree().distinct().toDB()).to.throw(NotSupported, 'distinct() is not supported on a recursive CTE query of categories on MySQL, which forbids DISTINCT in the recursive member: remove duplicate rows in code');
    });

    it('refuses distinct() before anything is sent', async () => {
      const sent: string[] = [];
      driver.executeOnDb = (stmt: string) => (sent.push(stmt), Promise.resolve([]));

      const err = await Promise.resolve(tree().distinct()).then(
        () => undefined,
        (e: unknown) => e,
      );

      expect(err).to.be.instanceOf(NotSupported);
      expect(sent).to.deep.eq([]);
    });

    it('compiles a recursive query without distinct() as before', () => {
      expect(tree().toDB().expression).to.eq(
        'WITH RECURSIVE recursive_cte(`Id`,`parent_id`) AS ( SELECT `Id`,`parent_id` FROM `categories` UNION ALL SELECT `$recursive$`.`Id`,`$recursive$`.`parent_id` FROM `categories` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`Id` ) SELECT * FROM recursive_cte',
      );
    });
  });

  describe('set membership', () => {
    const statement = (values: any[], not = false) => driver.Container.resolve<InSetStatement>(InSetStatement, ['Role', values, not, undefined]);

    it('uses the mysql implementation', () => {
      expect(statement(['admin'])).to.be.instanceOf(MySqlInSetStatement);
    });

    /**
     * FIND_IN_SET stays MySQL's answer — it is the right one here. What changed is
     * where it lives: it used to be registered in `@spinajs/orm-sql`, which every
     * other driver inherits from, and they inherited a function their database does
     * not have.
     */
    it('compiles to FIND_IN_SET', () => {
      const { Statements, Bindings } = statement(['admin']).build();

      expect(Statements[0]).to.eq('((FIND_IN_SET(?, `Role`) > 0))');
      expect(Bindings).to.deep.eq(['admin']);
    });

    it('ORs several values together', () => {
      const { Statements, Bindings } = statement(['admin', 'user']).build();

      expect(Statements[0]).to.eq('((FIND_IN_SET(?, `Role`) > 0) OR (FIND_IN_SET(?, `Role`) > 0))');
      expect(Bindings).to.deep.eq(['admin', 'user']);
    });

    it('ANDs the negation of every value', () => {
      const { Statements } = statement(['admin', 'user'], true).build();

      expect(Statements[0]).to.eq('(NOT (FIND_IN_SET(?, `Role`) > 0) AND NOT (FIND_IN_SET(?, `Role`) > 0))');
    });

    it('matches nothing for an empty value list, and everything for its negation', () => {
      expect(statement([]).build().Statements[0]).to.eq('(1 = 0)');
      expect(statement([], true).build().Statements[0]).to.eq('(1 = 1)');
    });

    it('keeps the OR connector when cloned', () => {
      const original = statement(['admin']);
      original.Boolean = WhereBoolean.OR;

      expect(original.clone().Boolean).to.eq(WhereBoolean.OR);
    });

    it('refuses a value containing the set delimiter', () => {
      expect(() => statement(['admin,user']).build()).to.throw(InvalidArgument, /delimiter/);
    });
  });
});
