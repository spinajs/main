import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';

import { OrmDriver } from '../src/driver.js';
import type { AlterTableQueryBuilder, Builder } from '../src/builders.js';
import type { IColumnDescriptor, ISupportedFeature, ITransactionContext } from '../src/interfaces.js';
import { TableKeyOperations } from '../src/table-key-operations.js';
import { recordSchemaTouches } from '../src/schema-touches.js';
import type { SchemaTouches } from '../src/schema-touches.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

class KeyDriver extends OrmDriver {
  constructor() {
    super({ Driver: 'key-fake', Name: 'keys' });
  }

  public async execute(_builder: Builder<unknown>): Promise<unknown> {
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

  public supportedFeatures(): ISupportedFeature {
    return { events: false, insertReturning: false };
  }

  public async tableInfo(): Promise<IColumnDescriptor[]> {
    return [];
  }

  protected async _begin(): Promise<ITransactionContext> {
    return { depth: 0 };
  }

  protected async _commit(): Promise<void> {}

  protected async _rollback(): Promise<void> {}

  protected async _savepoint(): Promise<void> {}

  protected async _releaseSavepoint(): Promise<void> {}

  protected async _rollbackToSavepoint(): Promise<void> {}

  protected async _dispose(): Promise<void> {}
}

class RecordingTableKeyOperations extends TableKeyOperations {
  public static calls: unknown[][] = [];

  public async dropUnique(table: string, columns: readonly string[]): Promise<void> {
    RecordingTableKeyOperations.calls.push(['dropUnique', this.driver, table, columns]);
  }

  public async schemaChangeTransaction<R>(run: () => Promise<R>): Promise<R> {
    RecordingTableKeyOperations.calls.push(['schemaChangeTransaction', this.driver]);
    return await run();
  }
}

describe('alterTable() dropUnique / OrmDriver.schemaChangeTransaction', () => {
  let driver: KeyDriver;

  beforeEach(() => {
    driver = new KeyDriver();
    driver.Container = DI.child();
    RecordingTableKeyOperations.calls = [];
  });

  afterEach(async () => {
    sinon.restore();
    await driver.Container.dispose();
  });

  it('rejects a unique drop with NotSupported naming the driver when it registers no TableKeyOperations', async () => {
    const execute = sinon.spy(driver, 'execute');

    await expect(driver.schema().alterTable('t', (table) => table.dropUnique(['a']))).to.be.rejectedWith(NotSupported, 'driver KeyDriver cannot drop a unique key');
    expect(execute.called).to.equal(false);
  });

  it('hands each unique drop, in call order, to the TableKeyOperations the driver registers, built for that driver', async () => {
    driver.Container.register(RecordingTableKeyOperations).as(TableKeyOperations);
    const execute = sinon.spy(driver, 'execute');

    await driver.schema().alterTable('teams', (table) => {
      table.dropUnique(['tenant_id', 'slug']);
      table.dropUnique(['code']);
    });

    expect(RecordingTableKeyOperations.calls).to.deep.equal([
      ['dropUnique', driver, 'teams', ['tenant_id', 'slug']],
      ['dropUnique', driver, 'teams', ['code']],
    ]);
    expect(execute.called).to.equal(false);
  });

  for (const [change, alter] of [
    ['adds a column', (table: AlterTableQueryBuilder) => table.string('tenant_id', 64)],
    ['drops a column', (table: AlterTableQueryBuilder) => table.dropColumn('code')],
    ['renames the table', (table: AlterTableQueryBuilder) => table.rename('squads')],
  ] as const) {
    it(`refuses, before anything runs, an alterTable() that drops a unique key and ${change}`, async () => {
      driver.Container.register(RecordingTableKeyOperations).as(TableKeyOperations);
      const execute = sinon.spy(driver, 'execute');

      await expect(
        driver.schema().alterTable('teams', (table) => {
          table.dropUnique(['slug']);
          alter(table);
        }),
      ).to.be.rejectedWith(NotSupported, 'drop a unique key in an alterTable() of its own');
      expect(RecordingTableKeyOperations.calls).to.deep.equal([]);
      expect(execute.called).to.equal(false);
    });
  }

  it('sends an alterTable() without unique drops to driver.execute()', async () => {
    const execute = sinon.spy(driver, 'execute');

    await driver.schema().alterTable('teams', (table) => table.dropColumn('code'));

    expect(execute.calledOnce).to.equal(true);
  });

  it('refuses to compile a unique drop on its own', () => {
    const builder = driver.schema().alterTable('teams', (table) => table.dropUnique(['slug']));

    expect(() => builder.toDB()).to.throw(NotSupported, 'execute the alterTable() instead');
  });

  it('records the altered table as a schema touch of the migration run', async () => {
    driver.Container.register(RecordingTableKeyOperations).as(TableKeyOperations);
    const touches: SchemaTouches = new Map();

    await recordSchemaTouches(touches, async () => {
      await driver.schema().alterTable('Teams', (table) => table.dropUnique(['slug']));
    });

    expect(touches.get('keys')).to.deep.equal(new Set(['teams']));
  });

  it('runs schemaChangeTransaction() in a plain transaction when the driver registers no TableKeyOperations', async () => {
    const transaction = sinon.spy(driver, 'transaction');
    let inside: boolean | undefined;

    const result = await driver.schemaChangeTransaction(async () => {
      inside = driver.Transactions.Current !== undefined;
      return 42;
    });

    expect(result).to.equal(42);
    expect(inside).to.equal(true);
    expect(transaction.calledOnce).to.equal(true);
  });

  it('hands schemaChangeTransaction() to the registered TableKeyOperations', async () => {
    driver.Container.register(RecordingTableKeyOperations).as(TableKeyOperations);

    expect(await driver.schemaChangeTransaction(() => Promise.resolve('done'))).to.equal('done');
    expect(RecordingTableKeyOperations.calls).to.deep.equal([['schemaChangeTransaction', driver]]);
  });
});
