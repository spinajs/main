import 'mocha';
import { expect } from 'chai';
import '@spinajs/orm-pglite';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';
import { DbTagBus } from '../src/index.js';
import { bootCacheApp, driverNamed } from './support/app.js';
import { Customer } from './support/models.js';

describe('the tag log on PGlite', function () {
  this.timeout(120_000);

  let app: TestApp;
  let database: TestDatabase;

  before(async () => {
    database = await createTestDatabase({ connection: 'main' });
    app = await bootCacheApp({ db: { DefaultConnection: 'main', Connections: [database.config] } });
  });

  after(async () => {
    await app.dispose();
    await database.dispose();
  });

  it('appends inside a Postgres transaction and another engine reads it back in one poll', async () => {
    const other = new DbTagBus();
    const got: string[] = [];
    const stop = other.subscribe((bumps) => got.push(...bumps.map((bump) => bump.tag)));
    try {
      await Customer.insert({ Id: 1, Name: 'ann' });
      await driverNamed('main').transaction(async () => {
        await Customer.update({ Name: 'x' }).where('Id', 1);
      });

      expect(await other.poll()).to.be.above(2);
      expect(got).to.include.members(['row:customer:1', 'any:customer']);
    } finally {
      stop();
    }
  });
});
