import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { Container, DI, Inject, NewInstance } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';

import { OrmDriver } from '../src/driver.js';
import { Builder, CreateSchemaQueryBuilder, SchemaCommentQueryBuilder, SchemaExistsQueryBuilder, SchemaQueryBuilder, TablesInQueryBuilder } from '../src/builders.js';
import { QueryMethod } from '../src/enums.js';
import { ICompilerOutput, IColumnDescriptor, ISupportedFeature, ITransactionContext, SchemaExistsCompiler, TablesInCompiler } from '../src/interfaces.js';
import { ISchemaDrop, SchemaDropResult, SchemaOperations } from '../src/schema-operations.js';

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

class RecordingSchemaOperations extends SchemaOperations {
  public static calls: unknown[][] = [];

  public async comment(schema: string): Promise<string | null | undefined> {
    RecordingSchemaOperations.calls.push(['comment', this.driver, schema]);
    return 'the comment';
  }

  public async create(schema: string, comment: string | undefined): Promise<void> {
    RecordingSchemaOperations.calls.push(['create', this.driver, schema, comment]);
  }

  public commentStatement(schema: string, comment: string): string {
    return `comment ${schema} ${comment}`;
  }

  public nameRefusal(schema: string): string | undefined {
    return schema === 'system' ? 'a system schema' : undefined;
  }

  public async drop(schema: string, drop: ISchemaDrop): Promise<SchemaDropResult> {
    RecordingSchemaOperations.calls.push(['drop', this.driver, schema, drop]);
    return { status: 'blocked', dependents: ['view other.v'] };
  }
}

const SOME_DROP: ISchemaDrop = { comment: 'live', tombstone: 'gone', refusal: 'no data', lockTimeoutMs: 100 };

describe('schema questions of a connection', () => {
  let driver: CatalogDriver;

  beforeEach(() => {
    driver = new CatalogDriver();
    driver.Container = DI.child();
  });

  afterEach(async () => {
    await driver.Container.dispose();
  });

  it('rejects with NotSupported naming the driver when it registers no compilers', async () => {
    await expect(driver.schema().schemaExists('app')).to.be.rejectedWith(NotSupported, 'driver CatalogDriver cannot tell whether a schema exists');
    await expect(driver.schema().tablesIn('app')).to.be.rejectedWith(NotSupported, 'driver CatalogDriver cannot list the tables of a schema');
    expect(driver.statements).to.be.empty;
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
      expect(await driver.schema().schemaExists('app')).to.equal(true);
      expect(driver.statements).to.deep.equal([{ expression: 'schema exists', bindings: ['app'] }]);
    });

    it('is false when the statement returns no row', async () => {
      driver.rows = [];
      expect(await driver.schema().schemaExists('missing')).to.equal(false);
    });

    it('maps the name column of each row to a set', async () => {
      driver.rows = [{ name: 'users' }, { name: 'v_users' }, { name: 'users' }];
      const tables = await driver.schema().tablesIn('app');
      expect([...tables]).to.deep.equal(['users', 'v_users']);
      expect(driver.statements).to.deep.equal([{ expression: 'tables in', bindings: ['app'] }]);
    });

    it('passes no schema on to the compiler when none is given', async () => {
      driver.rows = [];
      expect((await driver.schema().tablesIn()).size).to.equal(0);
      expect(driver.statements).to.deep.equal([{ expression: 'tables in', bindings: [undefined] }]);
    });
  });

  it('refuses schemaComment(), createSchema(), schemaCommentStatement(), schemaNameRefusal() and dropSchema() with NotSupported naming the driver when it registers no SchemaOperations', async () => {
    await expect(driver.schema().schemaComment('app')).to.be.rejectedWith(NotSupported, 'driver CatalogDriver cannot create, comment or drop schemas');
    await expect(driver.schema().createSchema('app', (s) => s.comment('c')).execute()).to.be.rejectedWith(NotSupported, 'driver CatalogDriver cannot create, comment or drop schemas');
    expect(() => driver.schema().schemaCommentStatement('app', 'c')).to.throw(NotSupported, 'driver CatalogDriver cannot create, comment or drop schemas');
    expect(() => driver.schema().schemaNameRefusal('app')).to.throw(NotSupported, 'driver CatalogDriver cannot create, comment or drop schemas');
    await expect(driver.schema().dropSchema('app', SOME_DROP).execute()).to.be.rejectedWith(NotSupported, 'driver CatalogDriver cannot create, comment or drop schemas');
  });

  it('hands the schema operations to the SchemaOperations the driver registers, built for that driver', async () => {
    RecordingSchemaOperations.calls = [];
    driver.Container.register(RecordingSchemaOperations).as(SchemaOperations);

    expect(await driver.schema().schemaComment('app')).to.equal('the comment');
    await driver.schema().createSchema('app', (s) => s.comment('mark'));
    expect(driver.schema().schemaCommentStatement('app', 'mark')).to.equal('comment app mark');
    expect(driver.schema().schemaNameRefusal('system')).to.equal('a system schema');
    expect(driver.schema().schemaNameRefusal('app')).to.equal(undefined);
    expect(await driver.schema().dropSchema('app', SOME_DROP)).to.deep.equal({ status: 'blocked', dependents: ['view other.v'] });

    expect(RecordingSchemaOperations.calls.map((call) => call[0])).to.deep.equal(['comment', 'create', 'drop']);
    expect(RecordingSchemaOperations.calls.every((call) => call[1] === driver)).to.equal(true);
    expect(RecordingSchemaOperations.calls[1].slice(2)).to.deep.equal(['app', 'mark']);
    expect(RecordingSchemaOperations.calls[2].slice(2)).to.deep.equal(['app', SOME_DROP]);
  });

  it('creates a schema without a comment when the builder names none', async () => {
    RecordingSchemaOperations.calls = [];
    driver.Container.register(RecordingSchemaOperations).as(SchemaOperations);

    await driver.schema().createSchema('app');

    expect(RecordingSchemaOperations.calls).to.deep.equal([['create', driver, 'app', undefined]]);
  });

  it('runs createSchema() and dropSchema() as SCHEMA queries without driver.execute()', async () => {
    driver.Container.register(RecordingSchemaOperations).as(SchemaOperations);

    const create = driver.schema().createSchema('app', (s) => s.comment('mark'));
    expect(create).to.be.instanceOf(CreateSchemaQueryBuilder);
    expect(create.QueryTarget.method).to.equal(QueryMethod.SCHEMA);
    await create;
    await driver.schema().dropSchema('app', SOME_DROP);

    expect(driver.statements).to.be.empty;
  });

  it('reads a schema comment in no query context, so a middleware that counts selects skips it as it skipped the raw read', () => {
    const read = new SchemaCommentQueryBuilder(driver.Container, driver, 'app');

    expect(read.QueryContext).to.equal(undefined);
    expect(read.QueryTarget.method).to.equal(QueryMethod.SCHEMA);
  });

  it('answers driver.schema() with the SchemaQueryBuilder subclass registered in the driver container', async () => {
    @NewInstance()
    @Inject(Container)
    class AnsweringSchema extends SchemaQueryBuilder {
      public schemaExists(): Promise<boolean> {
        return Promise.resolve(true);
      }
    }
    driver.Container.register(AnsweringSchema).as(SchemaQueryBuilder);

    expect(driver.schema()).to.be.instanceOf(AnsweringSchema);
    expect(await driver.schema().schemaExists('anything')).to.equal(true);
  });
});
