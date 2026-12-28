/**
 * `mssql` refuses a request of a transaction while another one of it runs (EREQINPROG, `lib/base/transaction.js`
 * `acquire`). The stand-in transaction answers the same way, so these tests need no server.
 */
import 'mocha';
import { expect } from 'chai';

import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Connection, HasMany, Model, ModelBase, Orm, OrmDriver, Primary, QueryContext, Relation } from '@spinajs/orm';
import type { IDriverOptions } from '@spinajs/orm';
import mssql from 'mssql';

import { MsSqlOrmDriver } from '../src/index.js';

const CONNECTION = 'mssql-parallel';
const DRIVER = 'orm-driver-mssql-parallel-fake';

const COLUMNS: Record<string, string[]> = { ps_owner: ['Id'], ps_book: ['Id', 'OwnerId'], ps_car: ['Id', 'OwnerId'] };
const ROWS: Record<string, Array<Record<string, number>>> = { ps_owner: [{ Id: 1 }], ps_book: [{ Id: 10, OwnerId: 1 }], ps_car: [{ Id: 20, OwnerId: 1 }] };

/** Answers reflection from COLUMNS and a select from ROWS, by the table the statement or its first input names. */
function answer(sql: string, table: unknown): unknown[] {
  if (sql.includes('INFORMATION_SCHEMA.TABLE_CONSTRAINTS')) return [{ COLUMN_NAME: 'Id', CONSTRAINT_TYPE: 'PRIMARY KEY' }];
  if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return (COLUMNS[String(table)] ?? []).map((COLUMN_NAME) => ({ COLUMN_NAME, DATA_TYPE: 'int', IS_NULLABLE: 'NO', COLUMN_DEFAULT: null, IS_IDENTITY: 0 }));
  return Object.entries(ROWS).find(([name]) => sql.includes(`[${name}]`))?.[1] ?? [];
}

class FakeRequest {
  private table: unknown;

  constructor(private readonly run: (sql: string) => Promise<void>) {}

  public input(_name: string, value: unknown): void {
    this.table ??= value;
  }

  public async query(sql: string) {
    await this.run(sql);
    return { recordset: answer(sql, this.table), rowsAffected: [0] };
  }
}

/** One connection: a second request while one runs is refused, and so is a COMMIT or ROLLBACK. */
class FakeTransaction {
  private active = false;

  constructor(private readonly sent: string[]) {}

  public begin(): Promise<void> {
    return Promise.resolve();
  }

  public commit(): Promise<void> {
    return this.end('COMMIT');
  }

  public rollback(): Promise<void> {
    return this.end('ROLLBACK');
  }

  public request(): FakeRequest {
    return new FakeRequest(async (sql) => {
      if (this.active) throw new mssql.TransactionError("Can't acquire connection for the request. There is another request in progress.", 'EREQINPROG');
      this.active = true;
      await new Promise((resolve) => setTimeout(resolve, 2));
      this.active = false;
      this.sent.push(sql);
      if (sql === 'FAIL') throw new Error('statement failed');
    });
  }

  private end(statement: string): Promise<void> {
    if (this.active) return Promise.reject(new mssql.TransactionError(`Can't end transaction. There is a request in progress.`, 'EREQINPROG'));
    this.sent.push(statement);
    return Promise.resolve();
  }
}

class ParallelMsSqlDriver extends MsSqlOrmDriver {
  public sent: string[] = [];

  constructor(options: IDriverOptions) {
    super(options);
    Object.assign(this, { _connectionPool: { transaction: () => new FakeTransaction(this.sent), request: () => new FakeRequest(() => Promise.resolve()) } });
  }

  public connect(): Promise<OrmDriver> {
    return Promise.resolve(this);
  }

  public disconnect(): Promise<OrmDriver> {
    return Promise.resolve(this);
  }
}

class ParallelConf extends FrameworkConfiguration {
  protected onLoad(): IConfigLike {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
      db: { StrictTableCheck: false, Connections: [{ Driver: DRIVER, Name: CONNECTION, Database: 'test' }] },
    };
  }
}

@Connection(CONNECTION)
@Model('ps_book')
class PsBook extends ModelBase<PsBook> {
  @Primary()
  public Id: number;

  public OwnerId: number;
}

@Connection(CONNECTION)
@Model('ps_car')
class PsCar extends ModelBase<PsCar> {
  @Primary()
  public Id: number;

  public OwnerId: number;
}

@Connection(CONNECTION)
@Model('ps_owner')
class PsOwner extends ModelBase<PsOwner> {
  @Primary()
  public Id: number;

  @HasMany(PsBook, { foreignKey: 'OwnerId' })
  public Books: Relation<PsBook, PsOwner>;

  @HasMany(PsCar, { foreignKey: 'OwnerId' })
  public Cars: Relation<PsCar, PsOwner>;
}

describe('mssql statements started together in one transaction', function () {
  this.timeout(15000);

  let driver: ParallelMsSqlDriver;

  beforeEach(async () => {
    DI.clearCache();
    DI.register(ParallelConf).as(Configuration);
    DI.register(ParallelMsSqlDriver).as(DRIVER);
    const orm = await DI.resolve(Orm);
    driver = orm.Connections.get(CONNECTION) as ParallelMsSqlDriver;
  });

  afterEach(() => {
    DI.clearCache();
  });

  after(() => {
    for (const type of [PsBook, PsCar, PsOwner, ParallelConf, ParallelMsSqlDriver]) DI.unregister(type);
  });

  it('populates two has-many relations', async () => {
    const [owner] = await driver.transaction(async () => await PsOwner.all().populate('Books').populate('Cars'));

    expect([owner.Books.map((b) => b.Id), owner.Cars.map((c) => c.Id)]).to.deep.eq([[10], [20]]);
  });

  it('runs them in call order, the rest also after one failed, and ends the transaction last', async () => {
    const run = (sql: string) => driver.executeOnDb(sql, [], QueryContext.Select);

    await driver.transaction(() => Promise.all([run('A'), run('B')]));
    const failure = await driver.transaction(() => Promise.all([run('FAIL'), run('C')])).catch((err: unknown) => err);

    expect(driver.sent).to.deep.eq(['A', 'B', 'COMMIT', 'FAIL', 'C', 'ROLLBACK']);
    expect(failure).to.have.nested.property('inner.message', 'statement failed');
  });
});
