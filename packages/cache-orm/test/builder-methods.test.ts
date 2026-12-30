import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { anyTag, bulkTag, partTag, rowTag } from '@spinajs/cache';
import { ConnectionSessionSettings, RawQuery, SelectQueryBuilder, SelectQueryExtension, UpdateQueryBuilder } from '@spinajs/orm';
import type { SessionSettings } from '@spinajs/orm';
import { CacheSelectExtension } from '../src/extension.js';
import type { TestApp } from '@spinajs/testing';
import { bootFixture, CoClient, CoOrder, fixtureDriver } from './fixture.js';

let tenantSettings: SessionSettings | undefined;

class TenantSettings extends ConnectionSessionSettings {
  public settings(): Promise<SessionSettings | undefined> {
    return Promise.resolve(tenantSettings);
  }
}

describe('cache-orm select builder methods', function () {
  this.timeout(10000);

  let app: TestApp;

  beforeEach(async () => {
    app = await bootFixture();
  });

  afterEach(() => app.dispose());

  it('are installed on the select builder only, by the extension the package registers', async () => {
    const extensions = await DI.resolve(Array.ofType(SelectQueryExtension));

    expect(extensions.some((e) => e instanceof CacheSelectExtension)).to.eq(true);
    for (const method of ['readSet', 'cacheTags', 'cacheKey']) {
      expect(Object.prototype.hasOwnProperty.call(SelectQueryBuilder.prototype, method), method).to.eq(true);
      expect(method in UpdateQueryBuilder.prototype, method).to.eq(false);
    }
  });

  describe('cacheTags()', () => {
    it('tags a lookup by key with its rows and the bulk tag of the table', () => {
      expect(CoOrder.query().whereIn('Id', [2, 1]).cacheTags()).to.deep.equal([rowTag('co_order', '2'), rowTag('co_order', '1'), bulkTag('co_order')]);
    });

    it('tags a partition read with its values and the bulk tag of the table', () => {
      const tags = CoOrder.where('client_id', 5).cacheTags({ partitions: () => ['client_id'] });

      expect(tags).to.deep.equal([partTag('co_order', 'client_id', '5'), bulkTag('co_order')]);
    });

    it('tags every other read of a table, a joined one included, with its any tag', () => {
      const tags = CoOrder.where('Total', '>', 1).populate('Client').cacheTags();

      expect(tags).to.deep.equal([anyTag('co_order'), anyTag('co_client')]);
    });

    it('has no tags for an opaque select', () => {
      expect(CoOrder.query().where(RawQuery.create('Total > 1')).cacheTags()).to.eq(undefined);
    });

    it('spells the table in lower case, as the tags a write bumps', () => {
      expect(fixtureDriver().select().from('CO_ORDER').where('Total', '>', 1).cacheTags()).to.deep.equal([anyTag('co_order')]);
    });
  });

  describe('cacheKey()', () => {
    it('is the same for the same statement and values, and differs with either', async () => {
      const key = await CoOrder.where('Id', 1).cacheKey();

      expect(await CoOrder.where('Id', 1).cacheKey()).to.eq(key);
      expect(await CoOrder.where('Id', 2).cacheKey()).to.not.eq(key);
      expect(await CoOrder.where('Total', 1).cacheKey()).to.not.eq(key);
    });

    it('differs with the session settings in scope', async () => {
      DI.register(TenantSettings).as(ConnectionSessionSettings);
      const key = await CoClient.where('Id', 1).cacheKey();

      tenantSettings = { 'app.tenant': 't1' };
      try {
        expect(await CoClient.where('Id', 1).cacheKey()).to.not.eq(key);
      } finally {
        tenantSettings = undefined;
      }
      expect(await CoClient.where('Id', 1).cacheKey()).to.eq(key);
    });

    it('describes a select only', () => {
      const update = fixtureDriver().update().in('co_order').update({ Total: 1 });

      expect(() => SelectQueryBuilder.prototype.readSet.call(update)).to.throw(InvalidOperation, /describes a select/);
    });
  });
});
