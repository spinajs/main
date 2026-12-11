import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, type Class } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import '@spinajs/log';
import { Orm, QueryContext } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const INSTANCE = 'orm-pglite-schemas-test';

// Driver objects that never connect.
const pglite = async (options?: Record<string, unknown>): Promise<PgliteOrmDriver> => await DI.child().resolve<PgliteOrmDriver>(PgliteOrmDriver, [{ Name: 'lite', Driver: 'orm-driver-pglite', Options: options }]);

describe('PGlite schemas() and optionsForSchemas()', () => {
  it('reads the schemas as the postgres driver does', async () => {
    expect((await pglite()).schemas()).to.deep.equal(['public']);
    expect((await pglite({ Shared: 'one', Schema: 'app' })).schemas()).to.deep.equal(['app']);
    expect((await pglite({ Shared: 'one', Schema: ['app', 'public'] })).schemas()).to.deep.equal(['app', 'public']);
  });

  it('refuses options of a connection with an instance of its own, naming the connection and Options.Shared', async () => {
    const own = await pglite({ Schema: 'app' });

    expect(() => own.optionsForSchemas(['first', 'app'])).to.throw(NotSupported, 'connection lite');
    expect(() => own.optionsForSchemas(['first', 'app'])).to.throw(NotSupported, 'Options.Shared');
  });

  it('judges the options it is given, not its own', async () => {
    const shared = await pglite({ Shared: 'one' });
    const own = await pglite();

    expect(() => shared.optionsForSchemas(['first'], { Name: 'other', Driver: 'orm-driver-pglite', Options: { Schema: 'app' } })).to.throw(NotSupported, 'connection other');
    expect(() => shared.optionsForSchemas(['first'], { Name: 'other', Driver: 'orm-driver-pglite', Options: { Shared: '' } })).to.throw(NotSupported, 'connection other');
    expect(() => shared.optionsForSchemas(['first'], { Name: 'other', Driver: 'orm-driver-pglite' })).to.throw(NotSupported, 'connection other');
    expect(own.optionsForSchemas(['first'], { Name: 'other', Driver: 'orm-driver-pglite', Options: { Shared: 'one' } }).Options).to.deep.equal({ Shared: 'one', Schema: ['first'] });
  });

  it('writes the schemas as a list for a shared instance and keeps the other options', async () => {
    const shared = await pglite({ Shared: 'one', Schema: 'app', RelaxedDurability: true });

    const placed = shared.optionsForSchemas(['first', 'app']);

    expect(placed.Name).to.equal('lite');
    expect(placed.Driver).to.equal('orm-driver-pglite');
    expect(placed.Options).to.deep.equal({ Shared: 'one', Schema: ['first', 'app'], RelaxedDurability: true });
    expect(shared.Options.Options).to.deep.equal({ Shared: 'one', Schema: 'app', RelaxedDurability: true });
  });

  describe('on a shared instance', function () {
    const configuration: Class<Configuration> = class SchemasConfiguration extends FrameworkConfiguration {
      public async resolve(): Promise<void> {
        await super.resolve();
        this.set('logger', SILENT);
        this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: 'base', Options: { Shared: INSTANCE } }] });
      }
    };

    let app: TestApp;
    let orm: Orm;
    let base: PgliteOrmDriver;

    const open = (name: string, schemas: string[]): PgliteOrmDriver => {
      orm.addConnection(name, base.optionsForSchemas(schemas, { ...base.Options, Name: name }));
      const added = orm.Connections.get(name);
      if (!(added instanceof PgliteOrmDriver)) throw new Error(`no connection ${name}`);
      return added;
    };

    const read = async (driver: PgliteOrmDriver, sql: string): Promise<unknown> => await driver.executeOnDb(sql, [], QueryContext.Select);

    before(async () => {
      app = await createTestApp({ configuration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
      orm = await app.resolve(Orm);
      const found = orm.Connections.get('base');
      if (!(found instanceof PgliteOrmDriver)) throw new Error('no connection base');
      base = found;

      const schema = base.schema();
      for (const name of ['ds_first', 'ds_second']) {
        await schema.raw(`CREATE SCHEMA ${name}`);
        await schema.raw(`CREATE TABLE ${name}.ds_items (owner text)`);
        await schema.raw(`INSERT INTO ${name}.ds_items VALUES ('${name}')`);
      }
      await schema.raw(`CREATE TABLE ds_second.ds_only_second (owner text)`);
      await schema.raw(`INSERT INTO ds_second.ds_only_second VALUES ('ds_second')`);
    });

    after(async () => {
      try {
        await base.schema().raw('DROP SCHEMA IF EXISTS ds_first, ds_second CASCADE');
      } finally {
        await app.dispose();
      }
    });

    it('opens a second connection that reads a table from the first schema of the list that has it', async () => {
      const view = open('ds_view', ['ds_first', 'ds_second']);

      expect(view.schemas()).to.deep.equal(['ds_first', 'ds_second']);
      expect(await read(view, 'SELECT owner FROM ds_items')).to.deep.equal([{ owner: 'ds_first' }]);
      expect(await read(view, 'SELECT owner FROM ds_only_second')).to.deep.equal([{ owner: 'ds_second' }]);
    });

    it('follows the order of the list', async () => {
      const reversed = open('ds_reversed', ['ds_second', 'ds_first']);

      expect(await read(reversed, 'SELECT owner FROM ds_items')).to.deep.equal([{ owner: 'ds_second' }]);
    });
  });
});
