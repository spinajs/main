import 'mocha';
import { resolve } from 'node:path';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { ConfigVar, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';
import { useTestApp } from '@spinajs/testing';
import '@spinajs/log';
import { ORM_CONFIGURATION_SCHEMA } from '../src/configuration-schema.js';
import * as schemaModule from '../src/configuration-schema.js';
import shippedFile from '../src/config/orm.js';

const shipped = {
  db: {
    Connections: [],
    Aliases: {},
    StrictTableCheck: true,
    MigrationCheck: 'fail',
    Explain: { Enabled: false, SlowQueryMs: 200, MaxPerMinute: 10, CaptureBindings: false },
    Models: { Source: 'database' },
    WriteCapture: { MaxRows: 0, Required: [] },
    Transaction: { TurnWarnMs: 30000 },
  },
};

describe('orm configuration schema registration', () => {
  it('is registered at import without a bootstrapper', () => {
    expect(DI.get(Array.ofType('__configurationSchema__'))).to.include(ORM_CONFIGURATION_SCHEMA);
    expect((schemaModule as Record<string, unknown>).OrmConfigurationBootstrapper).to.be.undefined;
  });

  it('declares db.Models.Source as an enum with the database default, for the typed configuration declarations', () => {
    expect(ORM_CONFIGURATION_SCHEMA.properties.Models).to.deep.equal({ type: 'object', properties: { Source: { enum: ['database', 'manifest'], default: 'database' } }, default: {} });
  });
});

describe('orm configuration schema defaults', () => {
  class SchemaConf extends FrameworkConfiguration {
    protected loadSources(): void {
      this.Sources = [];
    }
  }

  const app = useTestApp({ configuration: SchemaConf });

  it('fills every db key from the schema with its default', () => {
    expect(app().config.get('db')).to.deep.equal(shipped.db);
  });

  it('fills the db keys of a configuration that resolved before the package was imported', async () => {
    const root = (app().config as FrameworkConfiguration).RootConfig;
    delete root.db;
    await import(new URL('../src/configuration-schema.js?late', import.meta.url).href);
    expect(app().config.get('db')).to.deep.equal(shipped.db);
  });

  it('refuses a db.WriteCapture.Required that is not a list of table names', () => {
    const config = app().config as FrameworkConfiguration;
    for (const value of ['invoice', { invoice: true }, null, 0, ['']]) {
      expect(() => config.set(['db', 'WriteCapture', 'Required'], value), JSON.stringify(value)).to.throw(InvalidConfiguration, 'db.WriteCapture.Required');
    }
    expect(config.get('db.WriteCapture.Required')).to.deep.equal([]);
  });

  it('refuses a db.Connections that is not a list of objects, db.Aliases that is not an object and a db.DefaultConnection that is not a name', () => {
    const config = app().config as FrameworkConfiguration;
    expect(() => config.set(['db', 'Connections'], { Name: 'main', Driver: 'orm-driver-sqlite' })).to.throw(InvalidConfiguration, 'db.Connections');
    expect(() => config.set(['db', 'Connections'], ['main'])).to.throw(InvalidConfiguration, 'db.Connections');
    expect(() => config.set(['db', 'Aliases'], 'main')).to.throw(InvalidConfiguration, 'db.Aliases');
    expect(() => config.set(['db', 'DefaultConnection'], {})).to.throw(InvalidConfiguration, 'db.DefaultConnection');
  });

  it('takes an alias that is a ConfigVar, as a package config ships one', () => {
    const config = app().config as FrameworkConfiguration;
    const late = new ConfigVar(() => undefined);
    expect(() => config.set(['db', 'Aliases'], { late })).to.not.throw();
    expect(config.get('db.Aliases.late')).to.be.instanceOf(ConfigVar);
  });
});

describe('shipped orm config of an app started with --app', () => {
  const appBaseDir = resolve('apps');

  class AppConf extends FrameworkConfiguration {
    constructor() {
      super({ app: 'shop', appBaseDir });
    }

    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): Record<string, unknown> {
      return structuredClone(shippedFile);
    }
  }

  const app = useTestApp({ configuration: AppConf });

  it('puts the migrations folder of the app into the shipped empty list', () => {
    expect(app().config.get('system.dirs.migrations')).to.deep.equal([resolve(appBaseDir, 'shop', 'migrations')]);
  });
});
