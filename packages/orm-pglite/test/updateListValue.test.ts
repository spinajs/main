import 'mocha';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import type { Configuration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { Orm, QueryContext } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

const configuration: Class<Configuration> = class UpdateListConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', SILENT);
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: 'lists' }] });
  }
};

describe('update of a postgres array column', function () {
  let app: TestApp;
  let driver: PgliteOrmDriver;

  before(async () => {
    app = await createTestApp({ configuration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    driver = (await app.resolve(Orm)).Connections.get('lists') as PgliteOrmDriver;
    await driver.executeOnDb('CREATE TABLE ul_posts (id int PRIMARY KEY, tags text[])', [], QueryContext.Schema);
  });

  after(() => app.dispose());

  for (const tags of [['a', 'b'], ['a'], []]) {
    it(`stores a list of ${tags.length} in the row the condition names`, async () => {
      await driver.del().from('ul_posts').where(true);
      await driver.insert().into('ul_posts').values({ id: 1, tags: ['x'] });
      await driver.insert().into('ul_posts').values({ id: 2, tags: ['y'] });

      await driver.update().in('ul_posts').update({ tags }).where('id', 1);

      expect(await driver.select().from('ul_posts').orderBy('id').asRaw()).to.deep.eq([
        { id: 1, tags },
        { id: 2, tags: ['y'] },
      ]);
    });
  }
});
