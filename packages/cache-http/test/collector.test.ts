import { AsyncLocalStorage } from 'node:async_hooks';
import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { CacheService, cache } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { CacheableModels } from '@spinajs/cache-orm';
import { DI } from '@spinajs/di';
import type { IActionLocalStoregeContext } from '@spinajs/http';
import { QueryResultCache, SelectQueryBuilder, executeSql, sql } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { ResponseReads } from '../src/index.js';
import { ResponseReadCollector } from '../src/orm/index.js';
import { bootOrmApp, mainDriver, seed, TagCustomer, TagInvoice, TagNote } from './support/orm.js';

async function collecting(action: () => Promise<unknown>, reads = new ResponseReads(cache(), 'response', [], 250)): Promise<ResponseReads> {
  const storage: IActionLocalStoregeContext = { requestId: 'r', responseStart: new Date(0), responseEnd: new Date(0), responseTime: 0, realIp: undefined, responseReads: reads };
  await DI.resolve<AsyncLocalStorage<IActionLocalStoregeContext>>(AsyncLocalStorage).run(storage, action);
  return reads;
}

describe('ResponseReadCollector', function () {
  this.timeout(30_000);

  let app: TestApp;

  beforeEach(async () => {
    app = await bootOrmApp();
    await seed();
  });

  afterEach(async () => {
    await app.dispose();
  });

  it('is the result cache the Orm consults', () => {
    expect(DI.get(QueryResultCache)).to.be.instanceOf(ResponseReadCollector);
  });

  it('records the tags of every select of a collecting request', async () => {
    const reads = await collecting(async () => {
      await TagInvoice.where('customer_id', 1);
      await TagCustomer.where('Id', 1);
    });

    expect(reads.tags()).to.deep.eq(['bulk:tag_customer', 'bulk:tag_invoice', 'part:tag_invoice:customer_id=1', 'row:tag_customer:1']);
    expect(reads.refusal()).to.eq(undefined);
  });

  it('records nothing for a select outside a collecting request, also while one is open and has read', async () => {
    const reads = new ResponseReads(cache(), 'response', [], 250);
    let release: () => void = () => undefined;
    let readInside: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const hasRead = new Promise<void>((resolve) => (readInside = resolve));
    const inside = collecting(async () => {
      await TagCustomer.where('Id', 1);
      readInside();
      await gate;
    }, reads);
    await hasRead;
    await TagInvoice.where('customer_id', 1);
    release();
    await inside;

    expect(reads.tags()).to.deep.eq(['bulk:tag_customer', 'row:tag_customer:1']);
  });

  it('reads the primary when a tag of the select was bumped within replicaGuardMs', async () => {
    const bump: TagBump = { tag: 'part:tag_invoice:customer_id=1', version: 'x' };
    await (await DI.resolve(CacheService)).bus.publish([bump]);
    const onPrimary = sinon.spy(SelectQueryBuilder.prototype, 'onPrimary');
    try {
      await collecting(async () => {
        await TagInvoice.where('customer_id', 1);
      });

      expect(onPrimary.called).to.eq(true);
    } finally {
      onPrimary.restore();
    }
  });

  it('notices raw SQL, which never reaches the result cache', async () => {
    const reads = await collecting(async () => {
      await TagInvoice.where('customer_id', 1);
      await executeSql(sql`select Id from tag_note`, { connection: 'main' });
    });

    expect(reads.refusal()).to.eq('unseen');
  });

  it('notices a select that asked for the primary, which skips the result cache', async () => {
    const reads = await collecting(async () => {
      await TagInvoice.where('customer_id', 1).onPrimary();
    });

    expect(reads.refusal()).to.eq('unseen');
  });

  it('refuses a response that read principal-scoped rows', async () => {
    const reads = await collecting(async () => {
      const query = TagInvoice.where('customer_id', 1);
      query.Context.principalScopes = ['test'];
      await query;
    });

    expect(reads.refusal()).to.eq('principal');
  });

  it('refuses principal-scoped rows read on the primary, also when the route names tags', async () => {
    const reads = await collecting(async () => {
      const query = TagInvoice.where('customer_id', 1).onPrimary();
      query.Context.principalScopes = ['test'];
      await query;
    }, new ResponseReads(cache(), 'response', ['any:tag_invoice'], 250));

    expect(reads.refusal()).to.eq('principal');
  });

  it('refuses principal-scoped rows read under a row lock, also when the route names tags', async () => {
    const reads = await collecting(async () => {
      const query = TagInvoice.where('customer_id', 1).forUpdate();
      query.Context.principalScopes = ['test'];
      await query;
    }, new ResponseReads(cache(), 'response', ['any:tag_invoice'], 250));

    expect(reads.refusal()).to.eq('principal');
  });

  it('notices a sub-select, whose before hooks run but which never reaches the result cache', async () => {
    const reads = await collecting(async () => {
      await TagInvoice.query().whereIn('customer_id', TagCustomer.query().select('Id'));
    });

    expect(reads.refusal()).to.eq('unseen');
  });

  it('refuses rows its own transaction wrote', async () => {
    const reads = await collecting(() =>
      mainDriver().transaction(async () => {
        await TagInvoice.update({ Status: 'paid' }).where('Id', 1);
        await TagInvoice.where('customer_id', 1);
      }),
    );

    expect(reads.refusal()).to.eq('uncommitted');
  });

  it('refuses a select inside an open transaction, also one that wrote nothing', async () => {
    const reads = await collecting(() =>
      mainDriver().transaction(async () => {
        await TagInvoice.where('customer_id', 1);
      }),
    );

    expect(reads.refusal()).to.eq('uncommitted');
  });

  it('names a table no cacheable model declares', async () => {
    const reads = await collecting(async () => {
      await TagNote.query();
    });

    expect(reads.refusal()).to.eq('untracked');
  });

  it('gives the response up when a select cannot be described', async () => {
    const readTags = sinon.stub(CacheableModels.prototype, 'readTags').throws(new Error('broken model index'));
    try {
      const reads = await collecting(async () => {
        await TagInvoice.where('customer_id', 1);
      });

      expect(reads.refusal()).to.eq('failed');
    } finally {
      readTags.restore();
    }
  });

  it('gives the response up when the store does not answer the versions of a select', async function () {
    this.timeout(2000);
    const reads = await collecting(async () => {
      await TagInvoice.where('customer_id', 1);
    }, new ResponseReads(cache('hanging'), 'response', [], 50));

    expect(reads.refusal()).to.eq('failed');
  });
});
