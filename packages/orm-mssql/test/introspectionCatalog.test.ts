import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import '@spinajs/log';
import { OrmDriver } from '@spinajs/orm';

import { MsSqlOrmDriver, toNamedParameters } from '../src/index.js';

const OWN_COLUMNS =
  "SELECT *, COLUMNPROPERTY(OBJECT_ID(QUOTENAME(TABLE_SCHEMA) + '.' + QUOTENAME(TABLE_NAME)), COLUMN_NAME, 'IsIdentity') AS IS_IDENTITY FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME=?";
const OWN_CONSTRAINTS =
  'SELECT C.COLUMN_NAME,T.CONSTRAINT_TYPE FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS T JOIN INFORMATION_SCHEMA.CONSTRAINT_COLUMN_USAGE C ON C.CONSTRAINT_NAME=T.CONSTRAINT_NAME AND C.CONSTRAINT_SCHEMA=T.CONSTRAINT_SCHEMA WHERE C.TABLE_NAME=?';
const OWN_INDEXES = `SELECT i.name AS name, c.name AS col, i.is_unique AS is_unique, i.is_primary_key AS is_primary
       FROM sys.indexes i
       JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
       JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
       JOIN sys.tables t ON t.object_id = i.object_id
       JOIN sys.schemas s ON s.schema_id = t.schema_id
       WHERE t.name = ? AND s.name = ? AND i.type > 0 AND ic.is_included_column = 0
       ORDER BY i.name, ic.key_ordinal`;
const OWN_UNIQUE_INDEXES = `SELECT i.name AS index_name, c.name AS column_name
       FROM sys.indexes i
       JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
       JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
       JOIN sys.tables t ON t.object_id = i.object_id
       JOIN sys.schemas s ON s.schema_id = t.schema_id
       WHERE t.name = ? AND s.name = ? AND i.is_unique = 1 AND i.is_primary_key = 0 AND i.has_filter = 0 AND i.is_disabled = 0 AND i.is_hypothetical = 0 AND ic.is_included_column = 0`;
const OWN_FOREIGN_KEYS = `SELECT fk.name AS name, pc.name AS col, rt.name AS ref_table, rc.name AS ref_col, fk.delete_referential_action_desc AS on_delete, fk.update_referential_action_desc AS on_update
       FROM sys.foreign_keys fk
       JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
       JOIN sys.tables t ON t.object_id = fk.parent_object_id
       JOIN sys.schemas s ON s.schema_id = t.schema_id
       JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
       JOIN sys.tables rt ON rt.object_id = fkc.referenced_object_id
       JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
       WHERE t.name = ? AND s.name = ?
       ORDER BY fk.name, fkc.constraint_column_id`;

/** The real driver with the server taken out: it records each statement and knows the databases in DATABASES. */
class RecordingMsSqlDriver extends MsSqlOrmDriver {
  public statements: Array<[string, unknown[]]> = [];

  public databases = new Set<string>();

  public async executeOnDb(stmt: string, params: unknown[]): Promise<unknown> {
    this.statements.push([stmt, params]);
    if (stmt.startsWith('SELECT DB_ID(')) return [{ id: this.databases.has(String(params[0])) ? 5 : null }];
    if (stmt.includes('INFORMATION_SCHEMA.COLUMNS')) return [{ COLUMN_NAME: 'Id', DATA_TYPE: 'int', IS_NULLABLE: 'NO', COLUMN_DEFAULT: null, IS_IDENTITY: 1 }];
    return [];
  }

  public async ping(): Promise<boolean> {
    return true;
  }

  public async connect(): Promise<OrmDriver> {
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    return this;
  }
}

/** Every catalog view a statement names, and the ones of them that `prefix` qualifies. */
const catalogViews = (stmt: string, prefix: string) => ({
  all: stmt.match(/(sys|INFORMATION_SCHEMA)\.\w+/g)?.length ?? 0,
  qualified: stmt.split(prefix).length - 1,
});

describe('mssql introspection of a catalog (statements)', () => {
  let driver: RecordingMsSqlDriver;

  const readAll = async (catalog?: string) => {
    driver.statements = [];
    const info = await driver.schema().tableInfo('t', catalog);
    const indexes = await driver.schema().tableIndexes('t', catalog);
    const keys = await driver.schema().tableForeignKeys('t', catalog);
    return { info, indexes, keys, statements: driver.statements };
  };

  before(async () => {
    driver = await DI.child().resolve(RecordingMsSqlDriver, [{ Name: 'mssql-catalog', Driver: 'orm-driver-mssql', Database: 'own', Options: { Schema: 'dbo' } }]);
    driver.databases = new Set(['own', 'other', 'v4_ox_35 q.x]?']);
  });

  it('reads the connection database through the unqualified views without a catalog', async () => {
    expect((await readAll()).statements).to.deep.equal([
      [`${OWN_COLUMNS} AND TABLE_SCHEMA=? ORDER BY ORDINAL_POSITION`, ['t', 'dbo']],
      [`${OWN_CONSTRAINTS} AND C.TABLE_SCHEMA=?`, ['t', 'dbo']],
      [OWN_UNIQUE_INDEXES, ['t', 'dbo']],
      [OWN_INDEXES, ['t', 'dbo']],
      [OWN_FOREIGN_KEYS, ['t', 'dbo']],
    ]);
  });

  it('reads the connection database through the unqualified views when the catalog is its own', async () => {
    expect((await readAll('own')).statements).to.deep.equal([
      [`${OWN_COLUMNS} AND TABLE_CATALOG=? AND TABLE_SCHEMA=? ORDER BY ORDINAL_POSITION`, ['t', 'own', 'dbo']],
      [`${OWN_CONSTRAINTS} AND C.TABLE_CATALOG=? AND C.TABLE_SCHEMA=?`, ['t', 'own', 'dbo']],
      [OWN_UNIQUE_INDEXES, ['t', 'dbo']],
      [OWN_INDEXES, ['t', 'dbo']],
      [OWN_FOREIGN_KEYS, ['t', 'dbo']],
    ]);
  });

  it('qualifies every catalog view with another database', async () => {
    const { info, statements } = await readAll('other');

    expect(info.map((c) => [c.Name, c.AutoIncrement, String(c.Schema)])).to.deep.equal([['Id', true, 'other']]);
    expect(statements.map(([stmt, params]) => [stmt.slice(0, 15), params])).to.deep.equal([
      ['SELECT DB_ID(?)', ['other']],
      ['SELECT *, (SELE', ['t', 'dbo']],
      ['SELECT C.COLUMN', ['t', 'dbo']],
      ['SELECT i.name A', ['t', 'dbo']],
      ['SELECT DB_ID(?)', ['other']],
      ['SELECT i.name A', ['t', 'dbo']],
      ['SELECT DB_ID(?)', ['other']],
      ['SELECT fk.name ', ['t', 'dbo']],
    ]);
    for (const [stmt] of statements.filter(([s]) => !s.startsWith('SELECT DB_ID('))) {
      const views = catalogViews(stmt, '[other].');
      expect(views.all, stmt).to.be.greaterThan(0);
      expect(views.qualified, stmt).to.equal(views.all);
      expect(stmt).not.to.contain('COLUMNPROPERTY').and.not.to.contain('TABLE_CATALOG');
    }
  });

  it('quotes the name of the other database', async () => {
    const { statements } = await readAll('v4_ox_35 q.x]?');

    expect(statements[1][0]).to.contain('FROM [v4_ox_35 q.x]]?].INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME=?');
    expect(statements[3][0]).to.contain('FROM [v4_ox_35 q.x]]?].sys.indexes i');
    expect(statements[5][0]).to.contain('FROM [v4_ox_35 q.x]]?].sys.indexes i');
    expect(statements[7][0]).to.contain('FROM [v4_ox_35 q.x]]?].sys.foreign_keys fk');
    expect(statements.filter(([s]) => !s.startsWith('SELECT DB_ID(')).every(([s]) => catalogViews(s, '[v4_ox_35 q.x]]?].').qualified === catalogViews(s, '').all)).to.equal(true);
    // what executeOnDb sends: the ? of the name is not taken for a placeholder
    expect(toNamedParameters(statements[5][0], 2)).to.contain('FROM [v4_ox_35 q.x]]?].sys.indexes i').and.contain('WHERE t.name = @p0 AND s.name = @p1');
  });

  it('reads a database that does not exist as no table, with one statement each', async () => {
    const { info, indexes, keys, statements } = await readAll('missing');

    expect([info, indexes, keys]).to.deep.equal([null, [], []]);
    expect(statements).to.deep.equal([
      ['SELECT DB_ID(?) AS id', ['missing']],
      ['SELECT DB_ID(?) AS id', ['missing']],
      ['SELECT DB_ID(?) AS id', ['missing']],
    ]);
  });

  it('refuses another database whose name holds a backtick, which the driver strips from every statement', async () => {
    driver.statements = [];
    for (const read of [() => driver.schema().tableInfo('t', 'a`b'), () => driver.schema().tableIndexes('t', 'a`b'), () => driver.schema().tableForeignKeys('t', 'a`b')]) {
      const error: unknown = await read().then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).to.be.instanceOf(InvalidArgument).and.have.property('message').that.contains('a`b');
    }
    expect(driver.statements).to.deep.equal([]);
  });
});
