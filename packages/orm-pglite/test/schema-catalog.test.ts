import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { Orm } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const SCHEMA = 'catalog_s';

const configuration: Class<Configuration> = class SchemaCatalogConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', SILENT);
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: 'catalog' }] });
  }
};

describe('PGlite schemaExists() and tablesIn(), inherited from the postgres driver', function () {
  let app: TestApp;
  let driver: PgliteOrmDriver;

  before(async () => {
    app = await createTestApp({ configuration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    driver = (await app.resolve(Orm)).Connections.get('catalog') as PgliteOrmDriver;

    const schema = driver.schema();
    await schema.raw(`CREATE SCHEMA ${SCHEMA}`);
    await schema.raw(`CREATE TABLE ${SCHEMA}.catalog_t (id serial PRIMARY KEY, name text)`);
    await schema.raw(`CREATE INDEX catalog_t_name_idx ON ${SCHEMA}.catalog_t (name)`);
    await schema.raw(`CREATE VIEW ${SCHEMA}.catalog_v AS SELECT id FROM ${SCHEMA}.catalog_t`);
    await schema.raw('CREATE TABLE catalog_default_t (id int)');
  });

  after(async () => {
    try {
      await driver.schema().raw(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
      await driver.schema().raw('DROP TABLE IF EXISTS catalog_default_t');
    } finally {
      await app.dispose();
    }
  });

  it('finds an existing schema', async () => {
    expect(await driver.schema().schemaExists(SCHEMA)).to.equal(true);
    expect(await driver.schema().schemaExists('public')).to.equal(true);
  });

  it('does not find an unknown schema', async () => {
    expect(await driver.schema().schemaExists('no_such_schema')).to.equal(false);
  });

  it('lists the tables and views of a schema, without its indexes and sequences', async () => {
    expect([...(await driver.schema().tablesIn(SCHEMA))].sort()).to.deep.equal(['catalog_t', 'catalog_v']);
  });

  it('lists the default schema without a schema', async () => {
    const tables = await driver.schema().tablesIn();
    expect(tables.has('catalog_default_t')).to.equal(true);
    expect(tables.has('catalog_t')).to.equal(false);
  });

  it('lists nothing for an unknown schema', async () => {
    expect((await driver.schema().tablesIn('no_such_schema')).size).to.equal(0);
  });
});
