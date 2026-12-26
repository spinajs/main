import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import '@spinajs/log';
import { InvalidArgument, InvalidOperation, MethodNotImplemented, NotSupported } from '@spinajs/exceptions';
import { DatetimeValueConverter, ICompilerOutput, IDriverOptions, ISelectQueryBuilder, IdentifierQuoter, InSetStatement, OrmException, QueryContext, RawQuery, SchemaQueryBuilder, ServerResponseMapper } from '@spinajs/orm';
import { DateTime } from 'luxon';
import mssql from 'mssql';

import { MsSqlOrmDriver, MsSqlTransactions } from '../src/index.js';
import { MsSqlInSetStatement } from '../src/statements.js';

/**
 * MSSQL's side of the dialect contract.
 *
 * Runs without a database for the same reason the MySQL one does: resolving the
 * driver is what registers its dialect classes, and a statement can be built and
 * read back without a server to execute it.
 */
describe('mssql dialect', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(MsSqlOrmDriver, [{ Name: 'mssql-dialect-test', Driver: 'orm-driver-mssql' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  /**
   * Brackets, not backticks. This driver imported the shared BACKTICK helper directly,
   * so every identifier a shared compiler produced for SQL Server came out as
   * `` `table` `` — invalid T-SQL that no compiler override could fix, because
   * shadowing a compiler does not shadow a function it calls internally.
   */
  it('registers its Transactions subclass', () => {
    expect(driver.Transactions).to.be.instanceOf(MsSqlTransactions);
  });

  it('quotes with brackets', () => {
    const quoter = driver.Container.resolve<IdentifierQuoter>(IdentifierQuoter);

    expect(quoter.quote('Role')).to.eq('[Role]');
    expect(quoter.quote('we]rd')).to.eq('[we]]rd]');
    expect(quoter.quoteQualified('dbo.users')).to.eq('[dbo].[users]');
  });

  it('writes into the schema given to into()', () => {
    const result = driver.insert().into('users', 'archive').values({ Id: 1 }).toDB();

    expect(result.expression).to.eq('INSERT INTO [archive].[dbo].[users]  ([Id]) VALUES (?); SELECT SCOPE_IDENTITY() as ID, @@ROWCOUNT as INSERTED;');
  });

  it('leaves into() with one argument unqualified', () => {
    const result = driver.insert().into('users').values({ Id: 1 }).toDB();

    expect(result.expression).to.eq('INSERT INTO [users]  ([Id]) VALUES (?); SELECT SCOPE_IDENTITY() as ID, @@ROWCOUNT as INSERTED;');
  });

  it('locks a table with a shared table lock held to the end of the transaction', async () => {
    const sent: string[] = [];
    driver.executeOnDb = (stmt: string) => (sent.push(stmt), Promise.resolve([]));
    // a transaction context in scope is all assertInTransaction() checks
    await driver.Transactions['TransactionStorage'].run({ depth: 0 }, () => driver.Transactions.lockTableShared('users'));

    expect(sent).to.deep.eq(['SELECT COUNT(*) FROM [users] WITH (TABLOCK, HOLDLOCK)']);
  });

  it('refuses lockTableShared outside a transaction', async () => {
    const err = await driver.Transactions.lockTableShared('users').then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).to.be.instanceOf(InvalidOperation);
    expect((err as Error).message).to.eq('lockTableShared must run inside a transaction');
  });

  it('refuses a table clone with MethodNotImplemented instead of sending MySQL syntax', () => {
    const schema = driver.Container.resolve(SchemaQueryBuilder, [driver]);

    const compile = () =>
      schema
        .cloneTable((clone) => {
          clone.shallowClone('users', 'users_copy');
        })
        .toDB();

    expect(compile).to.throw(MethodNotImplemented, 'table clone is not supported on mssql');
  });

  it('writes datetimes as DATETIMEOFFSET(3), defaulting to SYSDATETIMEOFFSET()', () => {
    const schema = driver.Container.resolve(SchemaQueryBuilder, [driver]);
    const ddl = ([schema.createTable('t', (table) => {
      table.dateTime('At').notNull().default().dateTime();
      table.timestamp('Seen');
      table.date('Day').default().date();
    }).toDB()].flat() as ICompilerOutput[]).map((o) => o.expression).join(';');

    expect(ddl).to.contain('[At] DATETIMEOFFSET(3) NOT NULL DEFAULT SYSDATETIMEOFFSET()');
    expect(ddl).to.contain('[Seen] DATETIMEOFFSET(3)');
    expect(ddl).to.contain('[Day] DATE DEFAULT CAST(SYSUTCDATETIME() AS DATE)');
  });

  it('refuses scheduled events, SQL Server Agent is not implemented', () => {
    const schema = driver.Container.resolve(SchemaQueryBuilder, [driver]);

    expect(driver.supportedFeatures().events).to.eq(false);
    expect(() => schema.createEvent('e', (event) => event.every(1, 'DAY').do(new RawQuery('SELECT 1'))).toDB()).to.throw(MethodNotImplemented, 'orm-driver-mssql has no native scheduled events');
    expect(() => schema.dropEvent('e').toDB()).to.throw(MethodNotImplemented, 'orm-driver-mssql has no native scheduled events');
  });

  describe('avg()', () => {
    const sql = (query: ISelectQueryBuilder) => (query.toDB() as ICompilerOutput).expression;

    it('averages an integer column with its fraction, on an aliased query and on a clone too', () => {
      const plain = driver.select().from('users').avg('Age', 'average');

      expect(sql(plain)).to.contain('AVG([Age] * 1.0) as [average]');
      expect(sql(plain.clone())).to.equal(sql(plain));
      expect(sql(driver.select().from('users', 'u').avg('Age'))).to.contain('AVG([u].[Age] * 1.0)');
    });

    it('leaves the other aggregates as they are', () => {
      expect(sql(driver.select().from('users').sum('Age', 'total'))).to.contain('SUM([Age]) as [total]');
    });
  });

  describe('set membership', () => {
    const statement = (values: any[], not = false) => driver.Container.resolve<InSetStatement>(InSetStatement, ['Role', values, not, undefined]);

    it('uses the mssql implementation', () => {
      expect(statement(['admin'])).to.be.instanceOf(MsSqlInSetStatement);
    });

    /**
     * CHARINDEX with `+` concatenation. MSSQL has neither `FIND_IN_SET` — which it
     * used to inherit and fail on — nor the `||` operator SQLite uses.
     */
    it('compiles to CHARINDEX', () => {
      const { Statements, Bindings } = statement(['admin']).build();

      expect(Statements[0]).to.contain('CHARINDEX(?');
      expect(Statements[0]).to.not.contain('FIND_IN_SET');
      expect(Bindings).to.deep.eq([',admin,']);
    });

    it('ORs several values together', () => {
      const { Statements, Bindings } = statement(['admin', 'user']).build();

      expect(Statements[0].match(/CHARINDEX/g)).to.have.lengthOf(2);
      expect(Statements[0]).to.match(/^\(\(.*\) OR \(.*\)\)$/);
      expect(Bindings).to.deep.eq([',admin,', ',user,']);
    });

    it('ANDs the negation of every value', () => {
      const { Statements } = statement(['admin', 'user'], true).build();

      expect(Statements[0]).to.match(/^\(NOT \(.*\) AND NOT \(.*\)\)$/);
    });

    it('matches nothing for an empty value list, and everything for its negation', () => {
      expect(statement([]).build().Statements[0]).to.eq('(1 = 0)');
      expect(statement([], true).build().Statements[0]).to.eq('(1 = 1)');
    });

    it('refuses a value containing the set delimiter', () => {
      expect(() => statement(['admin,user']).build()).to.throw(InvalidArgument, /delimiter/);
    });
  });
});

describe('mssql statements', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;
  const sql = (q: { toDB(): unknown }) => {
    const out = q.toDB() as ICompilerOutput | ICompilerOutput[];
    return (Array.isArray(out) ? out[0] : out);
  };
  const schema = () => driver.Container.resolve(SchemaQueryBuilder, [driver]);

  beforeEach(async () => {
    driver = await DI.resolve(MsSqlOrmDriver, [{ Name: 'mssql-statements-test', Driver: 'orm-driver-mssql', Database: 'test' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('maps an insert response', () => {
    const mapper = driver.Container.resolve(ServerResponseMapper);

    expect(mapper.read({ RowsAffected: 1, LastInsertId: 7, Returning: [] })).to.deep.eq({ RowsAffected: 1, LastInsertId: 7, Returning: [] });
    expect(mapper.read([{ ID: 9 }]).LastInsertId).to.eq(9);
  });

  it('runs several parameterized statements in one transaction', async () => {
    const request = () => Object.assign(new mssql.Request(), { query: () => Promise.resolve({ recordset: [], rowsAffected: [0] }) });
    const transaction = { begin: () => Promise.resolve(), commit: () => Promise.resolve(), rollback: () => Promise.resolve(), request };
    (driver as any)._connectionPool = { transaction: () => transaction, request };

    await driver.transaction(async () => {
      await driver.executeOnDb('SELECT ?', [1], QueryContext.Select);
      await driver.executeOnDb('SELECT ?', [2], QueryContext.Select);
    });
  });

  it('opens a pool of its own per connection, on the configured port and database', async () => {
    const queries: string[] = [];
    const proto = mssql.ConnectionPool.prototype as any;
    const { connect, request } = proto;
    proto.connect = function () {
      return Promise.resolve(this);
    };
    proto.request = () => ({ input() {}, query: (q: string) => (queries.push(q), Promise.resolve({ recordset: [], rowsAffected: [0] })) });

    try {
      const a = await DI.resolve(MsSqlOrmDriver, [{ Name: 'a', Driver: 'orm-driver-mssql', Host: 'h', Port: 14330, Database: 'my db' } as any]);
      const b = await DI.resolve(MsSqlOrmDriver, [{ Name: 'b', Driver: 'orm-driver-mssql', Host: 'h', Database: 'other' } as any]);
      await a.connect();
      await b.connect();

      expect((a as any)._connectionPool).to.not.eq((b as any)._connectionPool);
      expect((a as any)._connectionPool.config.port).to.eq(14330);
      expect(queries).to.include('USE [my db]');
    } finally {
      proto.connect = connect;
      proto.request = request;
    }
  });

  it('reflects nullability, identity and length of a column', async () => {
    driver.executeOnDb = (stmt: string) =>
      Promise.resolve(stmt.includes('INFORMATION_SCHEMA.COLUMNS') ? [{ COLUMN_NAME: 'Name', DATA_TYPE: 'nvarchar', IS_NULLABLE: 'NO', CHARACTER_MAXIMUM_LENGTH: 50, IS_IDENTITY: 0 }, { COLUMN_NAME: 'Id', DATA_TYPE: 'int', IS_NULLABLE: 'NO', CHARACTER_MAXIMUM_LENGTH: null, IS_IDENTITY: 1 }] : []);

    const [name, id] = await driver.schema().tableInfo('users');

    expect(name).to.include({ Nullable: false, AutoIncrement: false, MaxLength: 50 });
    expect(id).to.include({ AutoIncrement: true });
  });

  it('names the unique indexes of a column, empty for a UNIQUE column in none that can be a target', async () => {
    const column = (COLUMN_NAME: string) => ({ COLUMN_NAME, DATA_TYPE: 'int', IS_NULLABLE: 'NO', CHARACTER_MAXIMUM_LENGTH: null, IS_IDENTITY: 0 });
    const indexReads: unknown[][] = [];
    driver.executeOnDb = (stmt: string, params: unknown[]) => {
      if (stmt.includes('sys.indexes')) indexReads.push(params);
      return Promise.resolve(
        stmt.includes('INFORMATION_SCHEMA.COLUMNS')
          ? ['Id', 'TenantId', 'Code', 'Slug', 'Email', 'Name'].map(column)
          : stmt.includes('INFORMATION_SCHEMA.TABLE_CONSTRAINTS')
          ? [
              { COLUMN_NAME: 'Id', CONSTRAINT_TYPE: 'PRIMARY KEY' },
              { COLUMN_NAME: 'TenantId', CONSTRAINT_TYPE: 'UNIQUE' },
              { COLUMN_NAME: 'Code', CONSTRAINT_TYPE: 'UNIQUE' },
              { COLUMN_NAME: 'Slug', CONSTRAINT_TYPE: 'UNIQUE' },
            ]
          : stmt.includes('sys.indexes')
          ? [
              { index_name: 'uq_tenant_code', column_name: 'TenantId' },
              { index_name: 'uq_tenant_code', column_name: 'Code' },
              { index_name: 'ix_email', column_name: 'Email' },
            ]
          : [],
      );
    };

    const columns = await driver.schema().tableInfo('users');

    expect(Object.fromEntries(columns.map((c) => [c.Name, c.UniqueConstraints]))).to.deep.eq({
      Id: undefined,
      TenantId: ['uq_tenant_code'],
      Code: ['uq_tenant_code'],
      Slug: [],
      Email: ['ix_email'],
      Name: undefined,
    });
    // no Options.Schema: the indexes of the table in any schema, as its columns are read
    expect(indexReads).to.deep.eq([['users']]);
  });

  it('upserts from the inserted values, on every unique column, without a model', () => {
    const out = sql(driver.insert().into('users').values({ Email: 'e', Tenant: 't', Name: 'n' }).onDuplicate(['Email', 'Tenant']).update(['Name']));

    expect(out.expression).to.contain('USING (SELECT ? AS [Email], ? AS [Tenant]) AS source ON (target.[Email] = source.[Email] AND target.[Tenant] = source.[Tenant])');
    expect(out.bindings).to.deep.eq(['e', 't', 'n', 'e', 't', 'n']);
  });

  it('refuses an upsert of more than one row before anything reaches the server', async () => {
    const sent: string[] = [];
    driver.executeOnDb = (stmt: string) => (sent.push(stmt), Promise.resolve([]));
    const upsert = driver.insert().into('users').values([{ Email: 'a', Name: 'A' }, { Email: 'b', Name: 'B' }]);
    upsert.onDuplicate('Email').update(['Name']);

    const err = await upsert.then(() => undefined, (e: unknown) => e);

    expect(err).to.be.instanceOf(NotSupported).and.have.property('message').that.contains('one row per statement');
    expect(sent).to.deep.eq([]);
  });

  it('refuses every statement of an upsert split by the binding limit, which matched each on the first row', () => {
    const wide = (id: number): Record<string, string | number> => ({ Email: `e${id}`, ...Object.fromEntries(Array.from({ length: 1000 }, (_v, i) => [`C${i}`, id])) });
    const upsert = driver.insert().into('users').values([wide(1), wide(2)]);
    upsert.onDuplicate('Email').update(['C0']);

    const statements = upsert.splitByDriverLimits();

    expect(statements).to.have.length(2);
    for (const statement of statements) expect(() => statement.toDB()).to.throw(NotSupported, 'one row per statement');
  });

  it('compiles an upsert of one row and an insert of several rows as before', () => {
    const one = sql(driver.insert().into('users').values({ Email: 'e', Name: 'n' }).onDuplicate('Email').update(['Name']));
    const many = sql(driver.insert().into('users').values([{ Email: 'a', Name: 'A' }, { Email: 'b', Name: 'B' }]));

    expect(one).to.deep.eq({
      expression:
        'MERGE INTO [users] WITH (HOLDLOCK) AS target USING (SELECT ? AS [Email]) AS source ON (target.[Email] = source.[Email]) WHEN MATCHED THEN UPDATE SET [Name] = ? WHEN NOT MATCHED THEN INSERT   ([Email],[Name]) VALUES (?,?); SELECT SCOPE_IDENTITY() as ID;',
      bindings: ['e', 'n', 'e', 'n'],
    });
    expect(many).to.deep.eq({ expression: 'INSERT INTO [users]  ([Email],[Name]) VALUES (?,?),(?,?); SELECT SCOPE_IDENTITY() as ID, @@ROWCOUNT as INSERTED;', bindings: ['a', 'A', 'b', 'B'] });
  });

  it('compiles an upsert with an empty update list as a MERGE without a WHEN MATCHED branch', () => {
    const out = sql(driver.insert().into('users').values({ Email: 'e', Name: 'n' }).onDuplicate('Email').update([]));

    expect(out).to.deep.eq({
      expression: 'MERGE INTO [users] WITH (HOLDLOCK) AS target USING (SELECT ? AS [Email]) AS source ON (target.[Email] = source.[Email]) WHEN NOT MATCHED THEN INSERT   ([Email],[Name]) VALUES (?,?); SELECT SCOPE_IDENTITY() as ID;',
      bindings: ['e', 'e', 'n'],
    });
  });

  describe('an upsert whose update list holds raw entries binds their bindings flat, in statement order', () => {
    const upsert = (update: RawQuery[]) => {
      const q = driver.insert().into('users').values({ Email: 'e', Name: 'n', Code: 'c' });
      q.onDuplicate('Email').update(update);
      return sql(q);
    };

    it('one raw entry with one binding', () => {
      const out = upsert([RawQuery.create('[Name] = ?', ['r'])]);

      expect(out.expression).to.contain('WHEN MATCHED THEN UPDATE SET [Name] = ? WHEN NOT MATCHED THEN INSERT   ([Email],[Name],[Code]) VALUES (?,?,?)');
      expect(out.bindings).to.deep.eq(['e', 'r', 'e', 'n', 'c']);
    });

    it('several raw entries, one with several bindings', () => {
      const out = upsert([RawQuery.create('[Name] = ?', ['r']), RawQuery.create('[Note] = ?', [1]), RawQuery.create('[Code] = CONCAT(?, ?)', ['p', 'q'])]);

      expect(out.expression).to.contain('WHEN MATCHED THEN UPDATE SET [Name] = ?,[Note] = ?,[Code] = CONCAT(?, ?) WHEN NOT MATCHED');
      expect(out.bindings).to.deep.eq(['e', 'r', 1, 'p', 'q', 'e', 'n', 'c']);
    });

    it('a raw entry without bindings adds none', () => {
      const out = upsert([RawQuery.create('[Name] = UPPER([Name])')]);

      expect(out.bindings).to.deep.eq(['e', 'e', 'n', 'c']);
    });

    it('a mixed update list binds plain values and raw bindings in statement order', () => {
      const q = driver.insert().into('users').values({ Email: 'e', Name: 'n', Code: 'c', Note: 'o' });
      q.onDuplicate('Email').update(['Code', RawQuery.create('[Name] = ?', ['r']), 'Note']);

      expect(sql(q).bindings).to.deep.eq(['e', 'c', 'r', 'o', 'e', 'n', 'c', 'o']);
    });
  });

  it('refuses insert or replace', () => {
    expect(() => driver.insert().into('users').values({ Name: 'n' }).orReplace().toDB()).to.throw(OrmException);
  });

  it('writes a limited delete as DELETE TOP (n)', () => {
    expect(sql(driver.del().from('users').take(5)).expression).to.contain('DELETE TOP (5) FROM');
  });

  it('sorts by every column and pages without an explicit sort', () => {
    expect(sql(driver.select().from('users').orderBy('A').orderByDescending('B')).expression).to.contain('ORDER BY [A] ASC, [B] DESC');

    const skipped = sql(driver.select().from('users').skip(10));
    expect(skipped.expression).to.match(/ORDER BY \(SELECT NULL\) OFFSET \? ROWS$/);
    expect(skipped.bindings).to.deep.eq([10]);
  });

  it('creates a table in T-SQL', () => {
    const out = sql(
      schema()
        .createTable('users', (t) => {
          t.int('Id').primaryKey().autoIncrement();
          t.string('Email').unique();
          t.boolean('Active').default().value(1);
          t.json('Data');
          t.dateTime('Born').default().date();
        })
        .ifExists(),
    ).expression as string;

    expect(out).to.match(/^IF OBJECT_ID\(N'\[users\]', N'U'\) IS NULL CREATE TABLE \[users\]/);
    expect(out.match(/UNIQUE/g)).to.have.lengthOf(1);
    expect(out).to.contain('[Active] BIT DEFAULT 1');
    expect(out).to.contain('[Data] NVARCHAR(MAX)');
    expect(out).to.contain('DEFAULT CAST(SYSUTCDATETIME() AS DATE)');
  });

  it('refuses table features it has no T-SQL for', () => {
    expect(() => sql(schema().createTable('t', (t) => t.int('Id')).temporary())).to.throw(NotSupported);
    expect(() => sql(schema().createTable('t', (t) => t.string('Name').charset('utf8')))).to.throw(NotSupported);
  });

  it('alters a table in T-SQL', () => {
    const out = schema()
      .alterTable('users', (t) => {
        t.string('Email', 64).notNull();
        t.string('SessionId', 64).notNull().modify();
        t.int('UserId').modify();
        t.string('Old').rename("N'ew");
        t.dropColumn('Gone');
        t.rename('people');
      })
      .toDB()
      .map((o) => o.expression);

    expect(out).to.deep.eq([
      'ALTER TABLE [users] DROP COLUMN [Gone]',
      'ALTER TABLE [users] ADD [Email] NVARCHAR(64) NOT NULL',
      'ALTER TABLE [users] ALTER COLUMN [SessionId] NVARCHAR(64) NOT NULL',
      'ALTER TABLE [users] ALTER COLUMN [UserId] INT NULL',
      "EXEC sp_rename N'[users].[Old]', N'N''ew', N'COLUMN'",
      "EXEC sp_rename N'[users]', N'people'",
    ]);

    const other = schema().alterTable('users', (t) => t.rename('people')).database('other');
    expect(other.toDB()[0].expression).to.eq("EXEC [other].sys.sp_rename N'[users]', N'people'");
  });

  it('refuses column alterations it has no T-SQL for', () => {
    expect(() => schema().alterTable('t', (t) => t.int('A').after('B')).toDB()).to.throw(NotSupported);
    expect(() => schema().alterTable('t', (t) => t.int('A').modify().default().value(1)).toDB()).to.throw(NotSupported);
  });

  it('writes a DateTime and a date string as UTC ISO', () => {
    const converter = driver.Container.resolve<DatetimeValueConverter>(DatetimeValueConverter);

    expect(converter.toDB(DateTime.fromISO('2024-05-01T10:30:00', { zone: 'UTC+2' }), null as any, null as any)).to.eq('2024-05-01T08:30:00.000Z');
    expect(converter.toDB('2024-05-01' as any, null as any, null as any)).to.eq('2024-05-01T00:00:00.000Z');
  });
});

describe('mssql table names qualified with a database', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  /** The table name each statement kind writes on a connection with the given `Options.Schema`, the builder given `database`. */
  const namesOf = async (schema: string | undefined, database: string | undefined) => {
    const options: IDriverOptions = { Name: 'mssql-qualified', Driver: 'orm-driver-mssql', Options: schema === undefined ? {} : { Schema: schema } };
    const driver = await DI.resolve(MsSqlOrmDriver, [options]);
    const ddl = () => driver.Container.resolve(SchemaQueryBuilder, [driver]);
    const sql = (out: ICompilerOutput | ICompilerOutput[]) => (Array.isArray(out) ? out[0] : out).expression;
    const qualify = <T extends { database(name: string): unknown }>(builder: T): T => (database ? (builder.database(database) as T) : builder);

    return [
      qualify(driver.select().from('t')).toDB().expression,
      qualify(driver.insert().into('t').values({ A: 1 })).toDB().expression,
      qualify(driver.update().in('t').update({ A: 1 }).where(true)).toDB().expression,
      qualify(driver.del().from('t').where('A', 1)).toDB().expression,
      sql(qualify(ddl().createTable('t', (t) => t.int('A'))).toDB()),
      sql(qualify(ddl().dropTable('t')).toDB()),
      ...qualify(ddl().alterTable('t', (t) => t.int('B'))).toDB().map((o) => o.expression),
    ];
  };

  const statementsFor = (table: string) => [
    `SELECT * FROM ${table}`,
    `INSERT INTO ${table}  ([A]) VALUES (?); SELECT SCOPE_IDENTITY() as ID, @@ROWCOUNT as INSERTED;`,
    `UPDATE ${table} SET [A] = ? WHERE 1 = 1`,
    `DELETE FROM ${table} WHERE [A] = ?`,
    `CREATE TABLE ${table} ([A] INT)`,
    `DROP TABLE ${table}`,
    `ALTER TABLE ${table} ADD [B] INT`,
  ];

  it('names the dbo schema between a database and a table when the connection sets no schema', async () => {
    expect(await namesOf(undefined, 'test')).to.deep.eq(statementsFor('[test].[dbo].[t]'));
  });

  it('reads an empty schema option as no schema', async () => {
    expect(await namesOf('', 'test')).to.deep.eq(statementsFor('[test].[dbo].[t]'));
  });

  it('names the connection schema between a database and a table', async () => {
    expect(await namesOf('s', 'test')).to.deep.eq(statementsFor('[test].[s].[t]'));
  });

  it('leaves a table without a database as it was', async () => {
    expect(await namesOf(undefined, undefined)).to.deep.eq(statementsFor('[t]'));
    expect(await namesOf('s', undefined)).to.deep.eq(statementsFor('[s].[t]'));
  });
});

describe('mssql joined table names', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  /** A join of `adresses` on a connection with the given `Database` and `Options.Schema`. */
  const joinOf = async (database: string | undefined, schema: string | undefined) => {
    const options: IDriverOptions = { Name: 'mssql-join', Driver: 'orm-driver-mssql', Database: database, Options: schema === undefined ? {} : { Schema: schema } };
    const driver = await DI.resolve(MsSqlOrmDriver, [options]);
    return driver
      .select()
      .select('*')
      .from('users')
      .leftJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: driver })
      .toDB().expression;
  };
  const joined = (from: string, table: string) => `SELECT [#users#].* FROM ${from} as [#users#] LEFT JOIN ${table} as [adresses] ON [#users#].[id] = [adresses].[addressId]`;

  it('names the dbo schema between the database and a joined table when the connection sets no schema', async () => {
    expect(await joinOf('test', undefined)).to.eq(joined('[users]', '[test].[dbo].[adresses]'));
    expect(await joinOf('test', '')).to.eq(joined('[users]', '[test].[dbo].[adresses]'));
  });

  it('names the connection schema between the database and a joined table', async () => {
    expect(await joinOf('test', 's')).to.eq(joined('[s].[users]', '[test].[s].[adresses]'));
  });

  it('names a joined table without a database as the table of the query', async () => {
    expect(await joinOf(undefined, undefined)).to.eq(joined('[users]', '[adresses]'));
    expect(await joinOf(undefined, 's')).to.eq(joined('[s].[users]', '[s].[adresses]'));
  });
});

describe('mssql catalog reads of the default schema', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  it('reads the indexes and keys of dbo when the schema option is empty', async () => {
    const options: IDriverOptions = { Name: 'mssql-empty-schema', Driver: 'orm-driver-mssql', Database: 'test', Options: { Schema: '' } };
    const driver = await DI.resolve(MsSqlOrmDriver, [options]);
    const sent: unknown[][] = [];
    driver.executeOnDb = (_stmt: string, params: unknown[]) => (sent.push(params), Promise.resolve([]));

    await driver.schema().tableIndexes('t');
    await driver.schema().tableForeignKeys('t');

    expect(sent).to.deep.eq([
      ['t', 'dbo'],
      ['t', 'dbo'],
    ]);
  });
});
