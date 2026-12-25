import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';

import { OrmDriver } from '../src/driver.js';
import { OrmException } from '../src/exceptions.js';
import { SchemaQueryBuilder } from '../src/builders.js';
import type { AlterTableQueryBuilder, Builder } from '../src/builders.js';
import type { LiveIndex } from '../src/introspection.js';
import type { ISupportedFeature, ITransactionContext } from '../src/interfaces.js';
import { TableKeyOperations } from '../src/table-key-operations.js';
import { Transactions } from '../src/transactions.js';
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
}

class FindingTableKeyOperations extends TableKeyOperations {
  public async dropUnique(): Promise<void> {}

  public async namesOver(columns: readonly string[], partial?: ReadonlySet<string>): Promise<string[]> {
    return (await this.uniqueKeysOver('teams', columns, partial)).map((k) => k.name);
  }
}

class RecordingTransactions extends Transactions {
  public static calls: unknown[][] = [];

  public async schemaChange<R>(run: () => Promise<R>): Promise<R> {
    RecordingTransactions.calls.push(['schemaChange', this.driver]);
    return await run();
  }
}

describe('TableKeyOperations.uniqueKeysOver()', () => {
  const index = (name: string, columns: string[], more: Partial<LiveIndex> = {}): LiveIndex => ({ name, columns, unique: true, primary: false, ...more });
  let keys: FindingTableKeyOperations;

  beforeEach(() => {
    const driver = new KeyDriver();
    driver.Container = DI.child();
    sinon.stub(SchemaQueryBuilder.prototype, 'tableIndexes').resolves([
      index('pk', ['tenant_id', 'slug'], { primary: true }),
      index('first', ['tenant_id', 'slug']),
      index('second', ['tenant_id', 'slug']),
      index('reversed', ['slug', 'tenant_id']),
      index('longer', ['tenant_id', 'slug', 'code']),
      index('plain', ['tenant_id', 'slug'], { unique: false }),
      index('prefix', ['tenant_id', 'slug'], { inexact: true }),
    ]);
    keys = new FindingTableKeyOperations(driver);
  });

  afterEach(() => sinon.restore());

  it('finds every unique key over exactly the columns, in their order', async () => {
    expect(await keys.namesOver(['tenant_id', 'slug'])).to.deep.equal(['first', 'second']);
  });

  it('leaves out the partial indexes the driver names', async () => {
    expect(await keys.namesOver(['tenant_id', 'slug'], new Set(['first']))).to.deep.equal(['second']);
  });

  it('refuses when no key is left', async () => {
    await expect(keys.namesOver(['tenant_id', 'slug'], new Set(['first', 'second']))).to.be.rejectedWith(OrmException, 'table teams has no unique key over (tenant_id, slug)');
  });
});

describe('alterTable() dropUnique / Transactions.schemaChange', () => {
  let driver: KeyDriver;

  beforeEach(() => {
    driver = new KeyDriver();
    driver.Container = DI.child();
    RecordingTableKeyOperations.calls = [];
    RecordingTransactions.calls = [];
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

  it('hands driver.Transactions.schemaChange() to the Transactions subclass the driver registers', async () => {
    driver.Container.register(RecordingTransactions).as(Transactions);

    expect(await driver.Transactions.schemaChange(() => Promise.resolve('done'))).to.equal('done');
    expect(RecordingTransactions.calls).to.deep.equal([['schemaChange', driver]]);
  });
});
