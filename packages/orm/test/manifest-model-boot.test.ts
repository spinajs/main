import { createTestApp, disposeTestApps, testManifest, withManifest } from '@spinajs/testing';
import { FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { ModelColumn, ModelEntry } from '@spinajs/manifest';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import * as sinon from 'sinon';
import '@spinajs/log';
import { Connection, CreatedAt, DatetimeValueConverter, extractModelDescriptor, Ignore, InsertQueryBuilder, Model, ModelBase, Orm, ORM_DB_VALUE_CONVERTERS, Primary, RawQuery, SqlDialect, UpdatedAt, Uuid } from '../src/index.js';
import type { IColumnDescriptor } from '../src/index.js';
import { col, live } from './schema-diff/fixture.js';
import { FakeSqliteDriver, logText } from './misc.js';

const CONNECTION = 'manifest-source';

let source: 'database' | 'manifest' = 'manifest';
let strictTableCheck = true;

/** Live columns per table; a table not listed is missing. */
const TABLES = new Map<string, IColumnDescriptor[]>();

@SqlDialect({ name: 'test', grammar: 'Sqlite', placeholders: 'question', families: {}, count: 'number', sum: {}, avg: {}, predicates: 'number', nativeTypes: { integer: ['integer'] } })
class ManifestSourceDriver extends FakeSqliteDriver {
  public async tableInfo(table: string): Promise<IColumnDescriptor[]> {
    return TABLES.get(table) ?? (null as unknown as IColumnDescriptor[]);
  }
}

class ManifestSourceConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): IConfigLike {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      db: { Models: { Source: source }, StrictTableCheck: strictTableCheck, Connections: [{ Driver: 'manifest-source-driver', Name: CONNECTION }] },
    };
  }
}

const entry = (className: string, tableName: string, columns: ModelColumn[]): ModelEntry => ({ id: `app:${className}`, className, tableName, connection: CONNECTION, columns, relations: [], source: { file: 'src/models.ts', line: 1, col: 1, package: 'app' } });

/** Declared here rather than at module scope: @Model registers globally, and after() unregisters them. */
function defineModels() {
  @Connection(CONNECTION)
  @Model('flagged')
  class Flagged extends ModelBase {
    @Primary()
    public Id: number;

    @Uuid()
    public Ref: string;

    @Ignore()
    public Note: string;
  }

  @Connection(CONNECTION)
  @Model('stamped')
  class Stamped extends ModelBase {
    @Primary()
    public Id: number;

    public At: unknown;

    public Flag: boolean;
  }

  /** Registered, but missing from the manifest: a stale manifest. */
  @Connection(CONNECTION)
  @Model('ghosts')
  class Ghost extends ModelBase {
    @Primary()
    public Id: number;
  }

  /** Two manifest models share its class and table name (an app subclass of a package model). */
  @Connection(CONNECTION)
  @Model('twins')
  class Twin extends ModelBase {
    @Primary()
    public Id: number;
  }

  @Connection(CONNECTION)
  @Model('filled')
  class Filled extends ModelBase {
    @Primary()
    public Id: number;

    @CreatedAt()
    public Created: DateTime;

    @UpdatedAt()
    public Updated: DateTime;

    @Uuid()
    public Ref: string;

    public Plain: string;
  }

  @Connection(CONNECTION)
  @Model('keyed')
  class Keyed extends ModelBase {
    @Primary()
    @Uuid()
    public Id: string;

    @Uuid()
    public Ref: string;
  }

  @Connection(CONNECTION)
  @Model('client_keyed')
  class ClientKeyed extends ModelBase {
    @Primary({ generated: 'uuid' })
    @Uuid()
    public Id: string;
  }

  return { Flagged, Stamped, Ghost, Twin, Filled, Keyed, ClientKeyed };
}

const MANIFEST = testManifest({
  models: [entry('Flagged', 'flagged', [col('Id', { family: 'integer', inferred: true }, { primary: true }), col('Ref', { family: 'text', inferred: true }), col('Note', { family: 'text', inferred: true })]),
    entry('Stamped', 'stamped', [col('Id', { family: 'integer', inferred: true }, { primary: true }), col('At', { family: 'datetime', inferred: true }), col('Flag', { family: 'boolean', inferred: true })]),
    entry('Twin', 'twins', [col('Id', { family: 'integer', inferred: true }, { primary: true })]),
    { ...entry('Twin', 'twins', [col('Id', { family: 'integer', inferred: true }, { primary: true })]), id: '@acme/twins:Twin' },
    entry('Filled', 'filled', [col('Id', { family: 'integer', inferred: true }, { primary: true }), ...['Created', 'Updated', 'Ref', 'Plain'].map((name) => col(name, { family: name === 'Ref' || name === 'Plain' ? 'text' : 'datetime', inferred: true }))]),
    entry('Keyed', 'keyed', [col('Id', { family: 'text', inferred: true }, { primary: true }), col('Ref', { family: 'text', inferred: true })]),
    entry('ClientKeyed', 'client_keyed', [col('Id', { family: 'text', inferred: true }, { primary: true })]),
  ],
});

async function boot(): Promise<Orm> {
  await createTestApp({ configuration: ManifestSourceConf, register: (c) => {
    c.register(ManifestSourceDriver).as('manifest-source-driver');
    withManifest(MANIFEST, 'require')(c);
  } });
  return DI.resolve(Orm);
}

describe('db.Models.Source = manifest at boot', () => {
  let models: ReturnType<typeof defineModels>;

  before(() => {
    models = defineModels();
  });

  after(() => {
    Object.values(models).forEach((m) => DI.unregister(m));
  });

  beforeEach(() => {
    source = 'manifest';
    strictTableCheck = true;
    TABLES.clear();
    TABLES.set('flagged', [live('Id', 'INTEGER', { PrimaryKey: true }), live('Ref', 'TEXT'), live('Note', 'TEXT')]);
    TABLES.set('stamped', [live('Id', 'INTEGER', { PrimaryKey: true }), live('At', 'TEXT'), live('Flag', 'INTEGER')]);
    TABLES.set('ghosts', [live('Id', 'INTEGER', { PrimaryKey: true }), live('Legacy', 'TEXT')]);
    TABLES.set('twins', [live('Id', 'INTEGER', { PrimaryKey: true }), live('Legacy', 'TEXT')]);
    TABLES.set('filled', [live('Id', 'INTEGER', { PrimaryKey: true }), ...['Created', 'Updated', 'Ref', 'Plain'].map((name) => live(name, 'TEXT'))]);
    TABLES.set('keyed', [live('Id', 'TEXT', { PrimaryKey: true, DefaultValue: RawQuery.create('lower(hex(randomblob(16)))') }), live('Ref', 'TEXT')]);
    TABLES.set('client_keyed', [live('Id', 'TEXT', { PrimaryKey: true })]);
  });

  afterEach(async () => {
    sinon.restore();
    await disposeTestApps();
  });

  const driftWarnings = (orm: Orm) => {
    const warn = sinon.spy((orm as unknown as { Log: { warn(...args: unknown[]): void } }).Log, 'warn');
    return () => warn.getCalls().map(logText).filter((t) => t.startsWith('Column drift'));
  };

  // first: the keys it registers stay in the process
  it("adds no datetime or date converter keys under 'database'", async () => {
    source = 'database';
    const orm = await boot();
    expect([...orm.Container.get(ORM_DB_VALUE_CONVERTERS)!.keys()].filter((k) => k === 'datetime' || k === 'date')).to.deep.equal([]);
  });

  it('converts by family, falls back to tableInfo() for a stale model, and reports a family mismatch without failing the boot', async () => {
    const orm = await boot();
    const columns = (model: typeof ModelBase) => extractModelDescriptor(model)!.Columns;
    expect(columns(models.Stamped).find((c) => c.Name === 'At')!.Converter).to.be.instanceOf(DatetimeValueConverter);
    expect(columns(models.Ghost).map((c) => `${c.Name}:${c.NativeType}`)).to.deep.equal(['Id:INTEGER', 'Legacy:TEXT']);
    expect(orm.ColumnDrift.map((d) => d.message)).to.deep.equal(['column stamped.Flag is INTEGER on connection manifest-source, model Stamped declares boolean']);
  });

  it('keeps the flags only decorators set: a manifest descriptor never clears @Uuid or @Ignore', async () => {
    await boot();
    const columns = extractModelDescriptor(models.Flagged)!.Columns;
    expect(columns.find((c) => c.Name === 'Ref')!.Uuid).to.equal(true);
    expect(columns.find((c) => c.Name === 'Note')!.Ignore).to.equal(true);
  });

  for (const modelSource of ['database', 'manifest'] as const) {
    it(`leaves a @Primary() @Uuid() key to the database under '${modelSource}'; generated: 'uuid' still fills it`, async () => {
      source = modelSource;
      await boot();
      expect(new models.Keyed().Id).to.be.oneOf([null, undefined]);
      expect(new models.ClientKeyed().Id).to.match(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });
  }

  it('still fills a @Uuid() column that is not a key under the manifest source', async () => {
    await boot();
    expect(new models.Keyed().Ref).to.match(/^[0-9a-f-]{36}$/);
  });

  it('warns again only the drift of the models a non-strict reload read', async () => {
    const orm = await boot();
    const warned = driftWarnings(orm);
    await orm.reloadTableInfo({ models: [models.Flagged] });
    expect(warned()).to.deep.equal([]);
    await orm.reloadTableInfo({ models: [models.Stamped] });
    expect(warned()).to.deep.equal(['Column drift: "column stamped.Flag is INTEGER on connection manifest-source, model Stamped declares boolean"']);
  });

  it('warns and reads the columns from the database for a model more than one manifest model matches', async () => {
    const orm = await boot();
    const warn = sinon.spy((orm as unknown as { Log: { warn(...args: unknown[]): void } }).Log, 'warn');
    await orm.reloadTableInfo({ models: [models.Twin] });
    expect(extractModelDescriptor(models.Twin)!.Columns.map((c) => `${c.Name}:${c.NativeType}`)).to.deep.equal(['Id:INTEGER', 'Legacy:TEXT']);
    expect(warn.getCalls().map(logText).filter((t) => t.includes('more than one manifest model'))).to.have.length(1);
  });

  for (const [modelSource, refused] of [
    ['manifest', false],
    ['database', true],
  ] as const) {
    it(`${refused ? 'refuses' : 'runs'} an insert of a model whose table was missing under '${modelSource}'`, async () => {
      source = modelSource;
      strictTableCheck = false;
      TABLES.delete('filled');
      await boot();
      // the fake driver compiles no SQL: the builder it is handed shows the columns
      const executed = sinon.stub(ManifestSourceDriver.prototype, 'execute').resolves({ RowsAffected: 1 });

      const err = await models.Filled.insert({ Id: 1, Plain: 'p' }).then(
        () => undefined,
        (e: Error) => e,
      );

      expect(extractModelDescriptor(models.Filled)!.TableMissing).to.equal(refused);
      if (refused) {
        expect(err?.message).to.equal('model Filled: table filled on connection manifest-source was missing when the Orm read it, so the model knows only its declared columns; create or attach the table, then call orm.reloadTableInfo()');
        expect(executed.called).to.equal(false);
      } else {
        expect(err).to.equal(undefined);
        const builder: unknown = executed.firstCall.args[0];
        expect(builder instanceof InsertQueryBuilder ? builder.getColumnValues('Plain') : builder).to.deep.equal(['p']);
      }
    });
  }

  it('warns about the nullability of a required column unless the ORM fills it on every new instance (@CreatedAt, @Uuid)', async () => {
    TABLES.set('filled', [live('Id', 'INTEGER', { PrimaryKey: true }), ...['Created', 'Updated', 'Ref', 'Plain'].map((name) => live(name, 'TEXT', { Nullable: true, DefaultValue: 'x' }))]);
    const orm = await boot();
    // the compiler records @UpdatedAt nullable; a manifest entry that does not is still checked
    expect(orm.ColumnDrift.filter((d) => d.table === 'filled').map((d) => [d.kind, d.column])).to.deep.equal([
      ['nullability', 'Updated'],
      ['nullability', 'Plain'],
    ]);
  });

  it('warns about a @Primary() @Uuid() key left to the database when its column has no default', async () => {
    TABLES.set('keyed', [live('Id', 'TEXT', { PrimaryKey: true }), live('Ref', 'TEXT')]);
    const orm = await boot();
    // client_keyed has no default either, but its key is generated: 'uuid', filled by the ORM
    expect(orm.ColumnDrift.filter((d) => d.kind === 'key').map((d) => d.message)).to.deep.equal([
      'key column keyed.Id of model Keyed is left to the database (@Primary() @Uuid()) on connection manifest-source, but the table gives it no default: an insert without a key fails',
    ]);
  });
});
