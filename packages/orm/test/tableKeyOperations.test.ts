import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';

import { OrmDriver } from '../src/driver.js';
import type { Builder } from '../src/builders.js';
import type { IColumnDescriptor, ISupportedFeature, ITransactionContext } from '../src/interfaces.js';
import { TableKeyOperations } from '../src/table-key-operations.js';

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

describe('OrmDriver dropUnique / schemaChangeTransaction', () => {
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

  it('rejects dropUnique() with NotSupported naming the driver when it registers no TableKeyOperations', async () => {
    await expect(driver.dropUnique('t', ['a'])).to.be.rejectedWith(NotSupported, 'driver KeyDriver cannot drop a unique key');
    await expect(new KeyDriver().dropUnique('t', ['a'])).to.be.rejectedWith(NotSupported, 'KeyDriver');
  });

  it('hands dropUnique() to the TableKeyOperations the driver registers, built for that driver', async () => {
    driver.Container.register(RecordingTableKeyOperations).as(TableKeyOperations);

    await driver.dropUnique('teams', ['tenant_id', 'slug']);

    expect(RecordingTableKeyOperations.calls).to.deep.equal([['dropUnique', driver, 'teams', ['tenant_id', 'slug']]]);
  });

  it('runs schemaChangeTransaction() in a plain transaction when the driver registers no TableKeyOperations', async () => {
    const transaction = sinon.spy(driver, 'transaction');
    let inside: boolean | undefined;

    const result = await driver.schemaChangeTransaction(async () => {
      inside = driver.CurrentTransaction !== undefined;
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
