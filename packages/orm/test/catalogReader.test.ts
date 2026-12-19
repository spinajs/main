import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI, NewInstance } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';

import { OrmDriver } from '../src/driver.js';
import { CatalogReader } from '../src/catalog-reader.js';
import { introspectSchema } from '../src/schema-diff/introspect.js';
import type { Builder } from '../src/builders.js';
import type { IColumnDescriptor, ISupportedFeature, ITransactionContext } from '../src/interfaces.js';
import type { LiveForeignKey, LiveIndex } from '../src/introspection.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

class ReaderDriver extends OrmDriver {
  public features: ISupportedFeature = { events: false, insertReturning: false };

  constructor() {
    super({ Driver: 'reader-fake', Name: 'reader' });
  }

  // schema diff probes a row of every table it finds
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
    return this.features;
  }

  public async tableInfo(name: string): Promise<IColumnDescriptor[]> {
    return [{ Name: `${name}_id` } as IColumnDescriptor];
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

@NewInstance()
class RecordingReader extends CatalogReader {
  public static calls: unknown[][] = [];

  public tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    RecordingReader.calls.push(['tableInfo', this.driver, name, schema]);
    return Promise.resolve([{ Name: 'recorded' } as IColumnDescriptor]);
  }

  public tableIndexes(name: string): Promise<LiveIndex[]> {
    RecordingReader.calls.push(['tableIndexes', this.driver, name]);
    return Promise.resolve([{ name: 'ix', columns: ['a'], unique: false, primary: false }]);
  }

  public tableForeignKeys(name: string): Promise<LiveForeignKey[]> {
    RecordingReader.calls.push(['tableForeignKeys', this.driver, name]);
    return Promise.resolve([]);
  }

  public foreignKeysEnforced(): Promise<boolean> {
    RecordingReader.calls.push(['foreignKeysEnforced', this.driver]);
    return Promise.resolve(true);
  }
}

describe('catalog reads of a connection', () => {
  let driver: ReaderDriver;

  // a driver and a container per test: a test that registers RecordingReader leaves the next one untouched
  beforeEach(() => {
    driver = new ReaderDriver();
    driver.Container = DI.child();
    RecordingReader.calls = [];
  });

  afterEach(async () => {
    await driver.Container.dispose();
  });

  it('answers schema().tableInfo() from the driver while it registers no CatalogReader', async () => {
    expect(await driver.schema().tableInfo('users')).to.deep.equal([{ Name: 'users_id' }]);
  });

  it('answers the four reads from the CatalogReader its container registers, built with that driver', async () => {
    driver.Container.register(RecordingReader).as(CatalogReader);

    expect(await driver.schema().tableInfo('users', 'app')).to.deep.equal([{ Name: 'recorded' }]);
    expect(await driver.schema().tableIndexes('users')).to.have.length(1);
    expect(await driver.schema().tableForeignKeys('users')).to.deep.equal([]);
    expect(await driver.schema().foreignKeysEnforced()).to.equal(true);
    expect(RecordingReader.calls.map((c) => c[0])).to.deep.equal(['tableInfo', 'tableIndexes', 'tableForeignKeys', 'foreignKeysEnforced']);
    expect(RecordingReader.calls.every((c) => c[1] === driver)).to.equal(true);
  });

  it('refuses tableIndexes(), tableForeignKeys() and foreignKeysEnforced() with NotSupported naming the driver when nothing reads them', async () => {
    await expect(driver.schema().tableIndexes('users')).to.be.rejectedWith(NotSupported, 'driver ReaderDriver cannot read the indexes of a table');
    await expect(driver.schema().tableForeignKeys('users')).to.be.rejectedWith(NotSupported, 'driver ReaderDriver cannot read the foreign keys of a table');
    await expect(driver.schema().foreignKeysEnforced()).to.be.rejectedWith(NotSupported, 'driver ReaderDriver cannot tell whether foreign keys are enforced');
  });

  it('schema diff reads indexes, foreign keys and enforcement only where supportedFeatures() says so', async () => {
    driver.Container.register(RecordingReader).as(CatalogReader);

    const blind = await introspectSchema(driver, ['users']);
    expect(blind.extras.get('users')).to.include({ indexes: undefined, foreignKeys: undefined });
    expect(blind.foreignKeysEnforced).to.equal(undefined);
    expect(RecordingReader.calls.map((c) => c[0])).to.deep.equal(['tableInfo']);

    driver.features = { ...driver.features, tableIndexes: true, tableForeignKeys: true, foreignKeyEnforcement: true };
    const seeing = await introspectSchema(driver, ['users']);
    expect(seeing.extras.get('users')?.indexes).to.have.length(1);
    expect(seeing.foreignKeysEnforced).to.equal(true);
  });
});
