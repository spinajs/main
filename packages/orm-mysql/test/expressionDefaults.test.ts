import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';

import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Connection, DateTime as DateTimeColumn, extractModelDescriptor, Model, ModelBase, Orm, Primary, RawQuery, UpdatedAt } from '@spinajs/orm';

import { MySqlOrmDriver, parseColumnDefault } from '../src/index.js';

const CONNECTION = 'mysql-expression-defaults';

class ExpressionDefaultsConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
      db: { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-mysql', Name: CONNECTION, Database: 'shop' }] },
    };
  }
}

const column = (COLUMN_NAME: string, COLUMN_TYPE: string, COLUMN_DEFAULT: string | null, EXTRA = '') => ({
  COLUMN_NAME,
  COLUMN_TYPE,
  DATA_TYPE: /^\w+/.exec(COLUMN_TYPE)?.[0],
  CHARACTER_MAXIMUM_LENGTH: null,
  COLUMN_COMMENT: '',
  COLUMN_DEFAULT,
  IS_NULLABLE: 'NO',
  EXTRA,
});

// as MySQL 8 reports them
const DOCS = [
  column('Id', 'int', null, 'auto_increment'),
  column('Title', 'varchar(64)', null),
  column('State', 'varchar(16)', 'draft'),
  column('Token', 'varchar(36)', 'uuid()', 'DEFAULT_GENERATED'),
  column('Label', 'varchar(36)', String.raw`concat(_utf8mb4\'a-\',left(uuid(),3))`, 'DEFAULT_GENERATED'),
  column('PublishedAt', 'datetime(3)', 'CURRENT_TIMESTAMP(3)', 'DEFAULT_GENERATED'),
  column('ModifiedAt', 'datetime(3)', 'CURRENT_TIMESTAMP(3)', 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)'),
];

/** Answers the catalog reads of `docs` and records every other statement. */
class CatalogOnlyMySqlDriver extends MySqlOrmDriver {
  public Sent: Array<[string, unknown]> = [];

  public connect(): Promise<this> {
    return Promise.resolve(this);
  }

  public disconnect(): Promise<this> {
    return Promise.resolve(this);
  }

  public executeOnDb(stmt: string, params: unknown[]): Promise<unknown> {
    if (stmt.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Promise.resolve(params[0] === 'docs' ? DOCS : []);
    }
    if (stmt.startsWith('SHOW FULL TABLES')) {
      return Promise.resolve([{ Table_type: 'BASE TABLE' }]);
    }
    if (stmt.startsWith('SHOW INDEXES')) {
      return Promise.resolve([{ Key_name: 'PRIMARY', Column_name: 'Id', Non_unique: 0 }]);
    }
    this.Sent.push([stmt, params]);
    return Promise.resolve({ LastInsertId: 1, RowsAffected: 1 });
  }
}

@Connection(CONNECTION)
@Model('docs')
class ExpressionDefaultDoc extends ModelBase {
  @Primary()
  public Id: number;

  public Title: string;

  public State: string;

  public Token: string;

  @DateTimeColumn()
  public PublishedAt: DateTime;

  @UpdatedAt()
  public ModifiedAt: DateTime;
}

describe('mysql expression defaults', function () {
  this.timeout(15000);

  describe('parseColumnDefault()', () => {
    const queryOf = (value: unknown) => (value instanceof RawQuery ? value.Query : value);

    it('reports an expression as a RawQuery its DDL accepts', () => {
      expect(queryOf(parseColumnDefault('uuid()', 'varchar', 'DEFAULT_GENERATED'))).to.eq('(uuid())');
      expect(queryOf(parseColumnDefault('curdate()', 'date', 'DEFAULT_GENERATED'))).to.eq('(curdate())');
      expect(queryOf(parseColumnDefault('(1 + 2)', 'int', 'DEFAULT_GENERATED'))).to.eq('((1 + 2))');
      expect(queryOf(parseColumnDefault('CURRENT_TIMESTAMP', 'timestamp', 'DEFAULT_GENERATED'))).to.eq('CURRENT_TIMESTAMP');
      expect(parseColumnDefault('uuid()', 'varchar', 'DEFAULT_GENERATED')).to.be.instanceOf(RawQuery);
    });

    it('removes the escaping of an expression, and keeps a backslash of a literal', () => {
      expect(queryOf(parseColumnDefault(String.raw`concat(_utf8mb4\'a-\',left(uuid(),3))`, 'varchar', 'DEFAULT_GENERATED'))).to.eq("(concat(_utf8mb4'a-',left(uuid(),3)))");
      expect(queryOf(parseColumnDefault(String.raw`_utf8mb4\'a\\\\b\'`, 'text', 'DEFAULT_GENERATED'))).to.eq(String.raw`(_utf8mb4'a\\b')`);
      expect(parseColumnDefault(String.raw`a\b`, 'varchar')).to.eq(String.raw`a\b`);
    });

    it('knows the current time of a datetime column where the server does not mark expressions', () => {
      expect(parseColumnDefault('CURRENT_TIMESTAMP(3)', 'datetime')).to.be.instanceOf(RawQuery);
      expect(parseColumnDefault('current_timestamp()', 'timestamp')).to.be.instanceOf(RawQuery);
    });

    it('leaves a literal a value', () => {
      expect(parseColumnDefault('CURRENT_TIMESTAMP', 'varchar')).to.eq('CURRENT_TIMESTAMP');
      expect(parseColumnDefault('2026-01-01 00:00:00', 'datetime')).to.eq('2026-01-01 00:00:00');
      expect(parseColumnDefault('5', 'int')).to.eq(5);
      expect(parseColumnDefault(null, 'datetime')).to.eq(null);
    });
  });

  describe('on a model', () => {
    let driver: CatalogOnlyMySqlDriver;

    beforeEach(async () => {
      DI.register(ExpressionDefaultsConfiguration).as(Configuration);
      DI.register(CatalogOnlyMySqlDriver).as('orm-driver-mysql');
      const orm = await DI.resolve(Orm);
      await orm.reloadTableInfo();
      driver = orm.Connections.get(CONNECTION) as CatalogOnlyMySqlDriver;
      driver.Sent = [];
    });

    afterEach(() => {
      DI.clearCache();
    });

    it('are left to the database by an insert', async () => {
      await new ExpressionDefaultDoc({ Title: 'a' }).insert();

      expect(driver.Sent).to.deep.eq([['INSERT INTO `shop`.`docs` (`Title`,`State`) VALUES (?,?)', ['a', 'draft']]]);
    });

    it('are written back in a column definition as valid SQL', async () => {
      const defaultOf = (name: string) => extractModelDescriptor(ExpressionDefaultDoc)?.Columns.find((c) => c.Name === name)?.DefaultValue as RawQuery;

      await driver.schema().alterTable('docs', (table) => {
        table.string('Token', 40).modify().notNull().default().raw(defaultOf('Token'));
        table.string('Label', 40).modify().notNull().default().raw(defaultOf('Label'));
      });

      const sent = driver.Sent.map(([stmt]) => stmt).join();
      expect(sent).to.contain('`Token` VARCHAR(40) NOT NULL DEFAULT (uuid())');
      expect(sent).to.contain("`Label` VARCHAR(40) NOT NULL DEFAULT (concat(_utf8mb4'a-',left(uuid(),3)))");
    });
  });
});
