import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';

import { DI, IContainer } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';

import { OrmDriver } from '../src/driver.js';
import { Builder, SessionSettingsQueryBuilder } from '../src/builders.js';
import { ICompilerOutput, IColumnDescriptor, ISupportedFeature, ITransactionContext, SessionSettingsQueryCompiler } from '../src/interfaces.js';
import { ConnectionSessionSettings } from '../src/session-settings.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const scope = new AsyncLocalStorage<Record<string, string>>();

class ScopedSettings extends ConnectionSessionSettings {
  static calls = 0;
  async settings(): Promise<Readonly<Record<string, string>> | undefined> {
    ScopedSettings.calls++;
    return scope.getStore();
  }
}

const log: string[] = [];

class LoggingCompiler extends SessionSettingsQueryCompiler {
  constructor(protected builder: SessionSettingsQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    log.push(`compile ${JSON.stringify(this.builder.Settings)}`);
    return { expression: 'SET', bindings: [] };
  }
}

class RefusingCompiler extends SessionSettingsQueryCompiler {
  public compile(): ICompilerOutput {
    throw new NotSupported('no session settings');
  }
}

class SettingsDriver extends OrmDriver {
  constructor(container: IContainer) {
    super({} as any);
    this.Container = container;
  }

  public async execute(builder: Builder<any>): Promise<any> {
    log.push(builder instanceof SessionSettingsQueryBuilder ? 'apply' : 'execute');
    return [];
  }

  /** Stands in for a driver's executeOnDb. */
  public statement(): Promise<string> {
    return this.Transactions.withSessionSettings(async () => {
      log.push(this.Transactions.Current === undefined ? 'statement' : 'statement in transaction');
      return 'done';
    });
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
    log.push('begin');
    return { depth: 0 };
  }

  protected async _commit(): Promise<void> {
    log.push('commit');
  }

  protected async _rollback(): Promise<void> {
    log.push('rollback');
  }

  protected async _savepoint(): Promise<void> {}

  protected async _releaseSavepoint(): Promise<void> {}

  protected async _rollbackToSavepoint(): Promise<void> {}

  protected async _dispose(): Promise<void> {}
}

describe('OrmDriver - session settings', () => {
  let container: IContainer;
  let driver: SettingsDriver;

  beforeEach(() => {
    log.length = 0;
    ScopedSettings.calls = 0;
    container = DI.child();
    container.register(LoggingCompiler).as(SessionSettingsQueryCompiler);
    container.register(ScopedSettings).as(ConnectionSessionSettings);
    driver = new SettingsDriver(container);
  });

  it('applies the settings right after BEGIN, compiled before it', async () => {
    await scope.run({ a: '1' }, () => driver.transaction(() => driver.statement()));
    expect(log).to.deep.equal(['compile {"a":"1"}', 'begin', 'apply', 'statement in transaction', 'commit']);
    expect(ScopedSettings.calls).to.equal(1);
  });

  it('runs a statement outside a transaction in one of its own when settings apply', async () => {
    expect(await scope.run({ a: '1' }, () => driver.statement())).to.equal('done');
    expect(log).to.deep.equal(['compile {"a":"1"}', 'begin', 'apply', 'statement in transaction', 'commit']);
    expect(ScopedSettings.calls).to.equal(1);
  });

  it('leaves a statement alone when no provider has settings', async () => {
    await driver.statement();
    await driver.transaction(() => driver.statement());
    expect(log).to.deep.equal(['statement', 'begin', 'statement in transaction', 'commit']);
  });

  it('merges providers, the later one winning', async () => {
    class Later extends ConnectionSessionSettings {
      async settings() {
        return { a: '2', b: '3' };
      }
    }
    container.register(Later).as(ConnectionSessionSettings);
    await scope.run({ a: '1' }, () => driver.statement());
    expect(log[0]).to.equal('compile {"a":"2","b":"3"}');
  });

  it('throws NotSupported before BEGIN on a dialect without session settings', async () => {
    container.register(RefusingCompiler).as(SessionSettingsQueryCompiler);
    await expect(scope.run({ a: '1' }, () => driver.statement())).to.be.rejectedWith(NotSupported);
    await expect(scope.run({ a: '1' }, () => driver.transaction(() => driver.statement()))).to.be.rejectedWith(NotSupported);
    expect(log).to.deep.equal([]);
  });
});

/** Refuses a request on a context that is not the open transaction, as mssql does (ENOTBEGUN). */
class RefusingAfterEndDriver extends SettingsDriver {
  protected override readonly ReroutesEndedTransaction = false;

  private live: ITransactionContext | undefined;

  public override statement(): Promise<string> {
    return this.Transactions.withSessionSettings(async () => {
      this.refuseEnded();
      return 'done';
    });
  }

  protected override async _begin(): Promise<ITransactionContext> {
    this.live = await super._begin();
    return this.live;
  }

  protected override async _commit(): Promise<void> {
    this.live = undefined;
    await super._commit();
  }

  protected override async _savepoint(): Promise<void> {
    this.refuseEnded();
  }

  private refuseEnded(): void {
    const ctx = this.Transactions.Ambient;
    if (ctx !== undefined && ctx !== this.live) throw new Error('Transaction has not begun');
  }
}

describe('OrmDriver - an ended transaction on a driver that keeps the refusal', () => {
  it('still refuses a late statement and a late transaction when session settings apply', async () => {
    log.length = 0;
    const container: IContainer = DI.child();
    container.register(LoggingCompiler).as(SessionSettingsQueryCompiler);
    container.register(ScopedSettings).as(ConnectionSessionSettings);
    const driver = new RefusingAfterEndDriver(container);
    const outcome = (p: Promise<unknown>) =>
      p.then(
        () => 'ran',
        () => 'refused',
      );

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<string[]> = Promise.resolve([]);
    await driver.transaction(async () => {
      // forgotten awaits: they start after the commit, under settings the transaction did not have
      late = gate.then(() => scope.run({ a: '1' }, async () => [await outcome(driver.statement()), await outcome(driver.transaction(() => driver.statement()))]));
    });
    release();

    expect(await late).to.deep.equal(['refused', 'refused']);
    expect(log.filter((entry) => entry === 'begin')).to.have.length(1);
  });
});

/** Holds its COMMIT until finishCommit(): work the transaction started can reach the driver while it is in flight. */
class SlowCommitDriver extends SettingsDriver {
  public committing: () => void = () => undefined;
  public readonly commitSent = new Promise<void>((resolve) => (this.committing = resolve));
  public finishCommit: () => void = () => undefined;
  private readonly commitDone = new Promise<void>((resolve) => (this.finishCommit = resolve));

  protected override async _commit(): Promise<void> {
    this.committing();
    await this.commitDone;
    await super._commit();
  }
}

describe('OrmDriver - a statement whose turn comes after its transaction ended', () => {
  it('runs in a transaction of its own with the session settings of its async path', async () => {
    log.length = 0;
    const container: IContainer = DI.child();
    container.register(LoggingCompiler).as(SessionSettingsQueryCompiler);
    container.register(ScopedSettings).as(ConnectionSessionSettings);
    const driver = new SlowCommitDriver(container);

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<unknown> = Promise.resolve();
    const outer = scope.run({ a: '1' }, () =>
      driver.transaction(async () => {
        // started inside the transaction while the COMMIT is in flight: a nested call that takes the turn, and a statement queued behind it
        late = driver.commitSent.then(() => Promise.all([driver.transaction(() => gate), driver.statement()]));
      }),
    );
    await driver.commitSent;
    await new Promise((resolve) => setImmediate(resolve));
    driver.finishCommit();
    await outer;
    release();
    await late;

    const count = (entry: string) => log.filter((line) => line === entry).length;
    // the outermost transaction, the nested call and the statement each ran as a transaction with the settings of this path
    expect([count('compile {"a":"1"}'), count('begin'), count('apply'), count('statement'), count('statement in transaction'), count('commit')]).to.deep.equal([3, 3, 3, 0, 1, 3]);
  });
});
