import { expect } from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import _ from 'lodash';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONFIGURATION_PROPERTY } from '@spinajs/configuration-common';
import { DI, NewInstance } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';
import { CatalogReader, IColumnDescriptor, OrmDriver, QueryContext } from '@spinajs/orm';
import { SqliteCatalogReader, SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { testHost } from '@spinajs/authz-testing';
import '@spinajs/log';

import { ConfiguratioDbSource, DbConfigSourceBotstrapper } from '../src/index.js';

const DRIVER = 'orm-driver-sqlite-attach-load';
const SLUG = 'loadCheck.value';

type Schema = 'main' | 's';

/** Where the connecting driver puts a `configuration` table, each holding one row whose value names its database. */
const layout = { file: '', table: 'configuration', tables: new Array<Schema>(), recording: false, statements: new Array<string>() };

/** An application driver that attaches `s` while it connects; the source opens it before any Orm exists. */
@NewInstance()
class AttachingDriver extends SqliteOrmDriver {
  public async connect(): Promise<OrmDriver> {
    await super.connect();
    await this.executeOnDb('ATTACH DATABASE ? AS s', [layout.file], QueryContext.Schema);
    for (const schema of layout.tables) {
      await this.executeOnDb(`CREATE TABLE ${schema}.${layout.table} (Id INTEGER PRIMARY KEY AUTOINCREMENT, Slug TEXT NOT NULL UNIQUE, Value TEXT, "Group" TEXT, Exposed INTEGER NOT NULL DEFAULT 0, Type TEXT NOT NULL)`, [], QueryContext.Schema);
      await this.executeOnDb(`INSERT INTO ${schema}.${layout.table} (Slug, Value, "Group", Exposed, Type) VALUES (?, ?, 'g', 1, 'string')`, [SLUG, `from-${schema}`], QueryContext.Schema);
    }
    layout.recording = true;
    return this;
  }

  public executeOnDb(stmt: string, params: unknown[], queryContext: QueryContext): Promise<unknown> {
    if (layout.recording) layout.statements.push(stmt);
    return super.executeOnDb(stmt, params, queryContext);
  }
}

const PG_DRIVER = 'orm-driver-sqlite-attach-load-pg';

/** Reads the connection's own Database as its default schema in tableInfo(), as postgres does; tableExists() takes it as a schema name. */
@NewInstance()
class PostgresMappingCatalog extends SqliteCatalogReader {
  public tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    return super.tableInfo(name, schema === this.driver.Options.Database ? undefined : schema);
  }
}

@NewInstance()
class PostgresMappingDriver extends AttachingDriver {
  public resolve(): void {
    super.resolve();
    this.Container.register(PostgresMappingCatalog).as(CatalogReader);
  }
}

describe('configuration source on a connection with a Database', function () {
  this.timeout(30000);

  let sandbox: string;
  let files = 0;
  let warn: sinon.SinonStub;
  let error: sinon.SinonStub;

  before(async () => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-config-db-source-load-'));
    await testHost.installHost();
    testHost.config().set(['logger'], { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] });
    DI.register(AttachingDriver).as(DRIVER);
    DI.register(PostgresMappingDriver).as(PG_DRIVER);
  });

  after(async () => {
    DI.unregister(AttachingDriver);
    DI.unregister(PostgresMappingDriver);
    testHost.config().reset();
    await testHost.uninstallHost();
    rmSync(sandbox, { recursive: true, force: true });
  });

  beforeEach(() => {
    files += 1;
    layout.file = join(sandbox, `s-${files}.sqlite`);
    layout.table = 'configuration';
    layout.recording = false;
    layout.statements = [];
    warn = sinon.stub(InternalLogger, 'warn');
    error = sinon.stub(InternalLogger, 'error');
  });

  afterEach(() => {
    warn.restore();
    error.restore();
    DI.uncache(ConfiguratioDbSource);
  });

  /** Loads the source over its own connection, as at boot before the Orm resolves; the value it gives the application. */
  async function load(tables: Schema[], connection: Record<string, unknown>, driver = DRIVER): Promise<unknown> {
    layout.tables = tables;
    const config = testHost.config();
    config.set(['db'], { DefaultConnection: 'sqlite', Connections: [{ Driver: driver, Filename: ':memory:', Name: 'sqlite', ...connection }] });

    const source = await DI.resolve(ConfiguratioDbSource);
    return _.get(await source.Load(config), SLUG);
  }

  const missingTableWarnings = () => warn.getCalls().filter((c) => String(c.args[0]).startsWith('Table for db configuration source not exists'));

  describe('Database names an attached database', () => {
    it('loads the rows of the table in that database when main has one too', async () => {
      expect(await load(['main', 's'], { Database: 's' })).to.equal('from-s');
    });

    it('loads the rows of the table only that database holds', async () => {
      expect(await load(['s'], { Database: 's' })).to.equal('from-s');
      expect(missingTableWarnings()).to.have.length(0);
    });

    it('loads nothing, with the missing-table warning, when only main holds the table', async () => {
      expect(await load(['main'], { Database: 's' })).to.equal(undefined);
      expect(missingTableWarnings()).to.have.length(1);
      expect(error.callCount).to.equal(0);
    });

    it('checks the table where the connection Database maps on postgres, not as a schema of that name', async () => {
      // the select that follows fails here ( `app` is not attached on sqlite ) and is logged: only the check is judged
      await load(['main'], { Database: 'app' }, PG_DRIVER);

      expect(missingTableWarnings()).to.have.length(0);
    });
  });

  describe('no Database', () => {
    it('reads main with the statements it ran before', async () => {
      expect(await load(['main', 's'], {})).to.equal('from-main');
      expect(layout.statements).to.deep.equal(["SELECT name FROM sqlite_master WHERE type='table' AND name=? LIMIT 1;", 'SELECT * FROM `configuration`']);
    });

    it('loads nothing when only an attached database holds the table', async () => {
      expect(await load(['s'], {})).to.equal(undefined);
      expect(missingTableWarnings()).to.have.length(1);
    });
  });

  describe('configuration_db_source naming another table or connection than DbConfig', () => {
    const registered = DI.RootContainer.Registry;
    let declared: unknown[] = [];

    beforeEach(() => {
      // other suites of the run declare exposed options; each test here declares its own
      declared = [...(registered.getValues(CONFIGURATION_PROPERTY.key) ?? [])];
      registered.removeValue(CONFIGURATION_PROPERTY.key);
    });

    afterEach(() => {
      registered.removeValue(CONFIGURATION_PROPERTY.key);
      declared.forEach((d) => registered.registerValue(CONFIGURATION_PROPERTY.key, d));
      testHost.config().set(['configuration_db_source'], {});
    });

    it('refuses the boot when an option is exposed and watched, naming both tables', async () => {
      layout.table = 'other';
      testHost.config().set(['configuration_db_source'], { table: 'other' });
      DI.register({ path: 'app.flag', options: { expose: true, exposeOptions: { type: 'string', watch: true } } }).asValue(CONFIGURATION_PROPERTY.key);

      const err = await load(['main'], {}).then(
        () => undefined,
        (e: unknown) => e,
      );

      expect((err as Error)?.message).to.equal(
        'configuration_db_source reads table other on connection sqlite, but the exposed options ( app.flag ) are written to and watched in table configuration on connection sqlite, where the DbConfig model is: drop configuration_db_source.table and .connection, or expose nothing',
      );
    });

    it('refuses another connection the same way', async () => {
      testHost.config().set(['configuration_db_source'], { connection: 'config-db' });
      DI.register({ path: 'app.flag', options: { expose: true, exposeOptions: { type: 'string' } } }).asValue(CONFIGURATION_PROPERTY.key);

      const err = await load(['main'], {}).then(
        () => undefined,
        (e: unknown) => e,
      );

      expect((err as Error)?.message).to.match(/^configuration_db_source reads table configuration on connection config-db, but the exposed options \( app.flag \) are written to and watched in table configuration on connection sqlite/);
    });

    it('loads the custom table when nothing is exposed, as a read-only source', async () => {
      layout.table = 'other';
      testHost.config().set(['configuration_db_source'], { table: 'other' });
      DI.register({ path: 'app.plain', options: { defaultValue: 1 } }).asValue(CONFIGURATION_PROPERTY.key);

      expect(await load(['main'], {})).to.equal('from-main');
    });

    it('loads the default table when an option is exposed', async () => {
      DI.register({ path: 'app.flag', options: { expose: true, exposeOptions: { type: 'string', watch: true } } }).asValue(CONFIGURATION_PROPERTY.key);

      expect(await load(['main'], {})).to.equal('from-main');
    });

    it('loads when the connection is named as db.DefaultConnection names it, with an option exposed', async () => {
      testHost.config().set(['configuration_db_source'], { connection: 'sqlite' });
      DI.register({ path: 'app.flag', options: { expose: true, exposeOptions: { type: 'string' } } }).asValue(CONFIGURATION_PROPERTY.key);

      expect(await load(['main'], {})).to.equal('from-main');
    });

    it('refuses an option exposed after the load, as a class imported from system.dirs declares it', async () => {
      layout.table = 'other';
      testHost.config().set(['configuration_db_source'], { table: 'other' });
      expect(await load(['main'], {})).to.equal('from-main');

      const bootstrapper = new DbConfigSourceBotstrapper();
      await bootstrapper.bootstrap();
      try {
        expect(() => DI.register({ path: 'app.late', options: { expose: true, exposeOptions: { type: 'string' } } }).asValue(CONFIGURATION_PROPERTY.key)).to.throw(
          'configuration_db_source reads table other on connection sqlite, but the exposed options ( app.late ) are written to',
        );
        expect(() => DI.register({ path: 'app.late-plain', options: { defaultValue: 1 } }).asValue(CONFIGURATION_PROPERTY.key)).to.not.throw();
      } finally {
        bootstrapper.unbind();
      }
    });
  });
});
