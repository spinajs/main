import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import '@spinajs/log';
import { CatalogReader, Orm } from '@spinajs/orm';
import { PostgresCatalogReader } from '@spinajs/orm-postgres';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

const configuration: Class<Configuration> = class CatalogReaderConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', SILENT);
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: 'catalog', Options: { Schema: 'shop' } }] });
  }
};

describe('postgres catalog reader on PGlite', function () {
  let app: TestApp;
  let driver: PgliteOrmDriver;

  before(async () => {
    app = await createTestApp({ configuration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    driver = (await app.resolve(Orm)).Connections.get('catalog') as PgliteOrmDriver;

    await driver.schema().createTable('cr_posts', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Title');
    });
  });

  after(async () => {
    await app.dispose();
  });

  it('registers PostgresCatalogReader for a PGlite connection', () => {
    expect(driver.Container.resolve(CatalogReader, [driver])).to.be.instanceOf(PostgresCatalogReader);
  });

  it('reads indexes and foreign keys, and refuses foreignKeysEnforced()', async () => {
    expect(driver.supportedFeatures()).to.include({ tableIndexes: true, tableForeignKeys: true });
    expect(driver.supportedFeatures().foreignKeyEnforcement).to.equal(undefined);
    expect(await driver.schema().tableIndexes('cr_posts')).to.not.be.empty;
    await expect(driver.schema().foreignKeysEnforced()).to.be.rejectedWith(NotSupported, 'cannot tell whether foreign keys are enforced');
  });
});
