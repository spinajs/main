import 'mocha';
import { AsyncLocalStorage } from 'async_hooks';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { DI } from '@spinajs/di';
import { OrmDriver, Transactions } from '../src/index.js';
import type { Builder, IColumnDescriptor, ISupportedFeature, ITransactionContext } from '../src/index.js';

class RecordingDriver extends OrmDriver {
  public readonly calls: string[] = [];

  constructor() {
    super({ Name: 'recording', Driver: 'recording' });
  }

  public async execute(_builder: Builder<unknown>): Promise<unknown[]> {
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
    this.calls.push('begin');
    return { depth: 0 };
  }

  protected async _commit(): Promise<void> {
    this.calls.push('commit');
  }

  protected async _rollback(): Promise<void> {
    this.calls.push('rollback');
  }

  protected async _savepoint(_ctx: ITransactionContext, name: string): Promise<void> {
    this.calls.push(`savepoint ${name}`);
  }

  protected async _releaseSavepoint(_ctx: ITransactionContext, name: string): Promise<void> {
    this.calls.push(`release ${name}`);
  }

  protected async _rollbackToSavepoint(_ctx: ITransactionContext, name: string): Promise<void> {
    this.calls.push(`rollback to ${name}`);
  }

  protected async _dispose(): Promise<void> {
    this.calls.push('dispose');
  }
}

describe('Transactions', () => {
  afterEach(() => sinon.restore());

  it('is one service per driver', () => {
    const d = new RecordingDriver();

    expect(d.Transactions).to.equal(d.Transactions);
    expect(new RecordingDriver().Transactions).to.not.equal(d.Transactions);
  });

  it('runs the protected primitives of its driver', async () => {
    const d = new RecordingDriver();

    await d.Transactions.run(async () => {
      await d.Transactions.run(async () => undefined);
    });

    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 'release sp_1', 'commit', 'dispose']);
  });

  it('hands its driver to the callback', async () => {
    const d = new RecordingDriver();

    expect(await d.Transactions.run(async (driver) => driver)).to.equal(d);
  });

  it('is the subclass the driver container registers', () => {
    class MarkedTransactions extends Transactions {}
    const d = new RecordingDriver();
    d.Container = DI.RootContainer.child();
    d.Container.register(MarkedTransactions).as(Transactions);

    expect(d.Transactions).to.be.instanceOf(MarkedTransactions);
  });

  it('is what driver.transaction() runs', async () => {
    const d = new RecordingDriver();
    const run = sinon.spy(d.Transactions, 'run');

    expect(await d.transaction(async () => 'done')).to.equal('done');
    expect(run.calledOnce).to.equal(true);
  });

  it('disables both storages on releaseStorage(), and a later transaction runs in its context again', async () => {
    const d = new RecordingDriver();
    const transactions = d.Transactions;
    const disable = sinon.spy(AsyncLocalStorage.prototype, 'disable');

    transactions.releaseStorage();
    expect(disable.callCount).to.equal(2);

    let inside = false;
    await d.transaction(async () => {
      inside = d.Transactions.Current !== undefined;
    });
    expect(inside).to.equal(true);
  });

  it('runs schemaChange() as a plain transaction of the driver', async () => {
    const d = new RecordingDriver();
    const transaction = sinon.spy(d, 'transaction');
    let inside: boolean | undefined;

    const result = await d.Transactions.schemaChange(async () => {
      inside = d.Transactions.Current !== undefined;
      return 'changed';
    });

    expect(result).to.equal('changed');
    expect(inside).to.equal(true);
    expect(transaction.calledOnce).to.equal(true);
    expect(d.calls).to.deep.equal(['begin', 'commit', 'dispose']);
  });
});
