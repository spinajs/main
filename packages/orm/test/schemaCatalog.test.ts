import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';

import { OrmDriver } from '../src/driver.js';
import { Builder, SchemaExistsQueryBuilder, TablesInQueryBuilder } from '../src/builders.js';
import { ICompilerOutput, IColumnDescriptor, ISupportedFeature, ITransactionContext, SchemaExistsCompiler, TablesInCompiler } from '../src/interfaces.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

class CatalogDriver extends OrmDriver {
  public statements: ICompilerOutput[] = [];
  public rows: unknown[] = [];

  constructor() {
    super({ Driver: 'catalog-fake', Name: 'catalog' });
  }

  public async execute(builder: Builder<unknown>): Promise<unknown> {
    const compiled = builder.toDB();
    this.statements.push(...(Array.isArray(compiled) ? compiled : [compiled]));
    return this.rows;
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

class FakeSchemaExistsCompiler extends SchemaExistsCompiler {
  constructor(private builder: SchemaExistsQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    return { expression: 'schema exists', bindings: [this.builder.Schema] };
  }
}

class FakeTablesInCompiler extends TablesInCompiler {
  constructor(private builder: TablesInQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    return { expression: 'tables in', bindings: [this.builder.Schema] };
  }
}

describe('OrmDriver schemaExists / tablesIn / schemas / optionsForSchemas', () => {
  let driver: CatalogDriver;

  beforeEach(() => {
    driver = new CatalogDriver();
    driver.Container = DI.child();
  });

  afterEach(async () => {
    await driver.Container.dispose();
  });

  it('rejects with NotSupported naming the driver when it registers no compilers', async () => {
    await expect(driver.schemaExists('app')).to.be.rejectedWith(NotSupported, 'driver CatalogDriver cannot tell whether a schema exists');
    await expect(driver.tablesIn('app')).to.be.rejectedWith(NotSupported, 'driver CatalogDriver cannot list the tables of a schema');
    expect(driver.statements).to.be.empty;
  });

  it('rejects with NotSupported on a driver built outside DI', async () => {
    const bare = new CatalogDriver();
    await expect(bare.schemaExists('app')).to.be.rejectedWith(NotSupported, 'CatalogDriver');
    await expect(bare.tablesIn()).to.be.rejectedWith(NotSupported, 'CatalogDriver');
  });

  it('throws NotSupported naming the driver from schemas() and optionsForSchemas()', () => {
    expect(() => driver.schemas()).to.throw(NotSupported, 'driver CatalogDriver cannot list the schemas it reads');
    expect(() => driver.optionsForSchemas(['app'])).to.throw(NotSupported, 'driver CatalogDriver cannot set the schemas a connection reads');
    expect(() => driver.optionsForSchemas(['app'], { Driver: 'catalog-fake', Name: 'other' })).to.throw(NotSupported, 'CatalogDriver');
  });

  describe('with the compilers registered', () => {
    beforeEach(() => {
      driver.Container.register(FakeSchemaExistsCompiler).as(SchemaExistsCompiler);
      driver.Container.register(FakeTablesInCompiler).as(TablesInCompiler);
    });

    it('is true when the statement returns a row', async () => {
      driver.rows = [{ found: 1 }];
      expect(await driver.schemaExists('app')).to.equal(true);
      expect(driver.statements).to.deep.equal([{ expression: 'schema exists', bindings: ['app'] }]);
    });

    it('is false when the statement returns no row', async () => {
      driver.rows = [];
      expect(await driver.schemaExists('missing')).to.equal(false);
    });

    it('maps the name column of each row to a set', async () => {
      driver.rows = [{ name: 'users' }, { name: 'v_users' }, { name: 'users' }];
      const tables = await driver.tablesIn('app');
      expect([...tables]).to.deep.equal(['users', 'v_users']);
      expect(driver.statements).to.deep.equal([{ expression: 'tables in', bindings: ['app'] }]);
    });

    it('passes no schema on to the compiler when none is given', async () => {
      driver.rows = [];
      expect((await driver.tablesIn()).size).to.equal(0);
      expect(driver.statements).to.deep.equal([{ expression: 'tables in', bindings: [undefined] }]);
    });
  });
});
