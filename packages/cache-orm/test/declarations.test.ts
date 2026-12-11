import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';
import { CacheInvalidationMiddleware, CacheUnlistedModel, CacheableModels, registerCacheable } from '../src/index.js';
import { bootCacheApp } from './support/app.js';
import { Customer, Invoice, Note } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class UnlistedCustomer extends Customer {}

describe('cacheable declarations against the booted Orm', () => {
  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it('indexes the models of the Orm', async () => {
    app = await bootCacheApp();
    const models = DI.resolve(CacheableModels);

    expect(models.Any).to.eq(true);
    expect(models.ofTable('INVOICE')?.model).to.eq(Invoice);
    expect(models.of(Customer)?.ttl).to.eq('1m');
    expect(models.of(Note)).to.eq(undefined);
    expect(models.all().map((entry) => entry.table)).to.include.members(['customer', 'invoice']);
  });

  it('refuses a declaration once the Orm resolved', async () => {
    app = await bootCacheApp();

    expect(() => registerCacheable(Note)).to.throw(InvalidOperation, 'registerCacheable(): Note cannot become cacheable after the application booted');
    expect(DI.resolve(CacheableModels).of(Note)).to.eq(undefined);
  });

  it('refuses a cacheable class the Orm does not list', async () => {
    // From cq-04 on the invalidation middleware builds the index at the first statement, inside bootCacheApp.
    const run = async (): Promise<void> => {
      app = await bootCacheApp({ register: () => registerCacheable(UnlistedCustomer, { ttl: '1m' }) });
      await Customer.get(1);
    };

    await expect(run()).to.be.rejectedWith(CacheUnlistedModel, 'UnlistedCustomer is declared cacheable, but the Orm does not list it');
  });

  it('fails the boot at the first statement when a cacheable class is not listed', async () => {
    const before = sinon.spy(CacheInvalidationMiddleware.prototype, 'beforeQueryExecution');
    const after = sinon.spy(CacheInvalidationMiddleware.prototype, 'afterQueryExecution');
    try {
      await expect(bootCacheApp({ register: () => registerCacheable(UnlistedCustomer, { ttl: '1m' }) })).to.be.rejectedWith(
        CacheUnlistedModel,
        'UnlistedCustomer is declared cacheable, but the Orm does not list it',
      );

      expect(before.exceptions.some((error) => error instanceof CacheUnlistedModel)).to.eq(true);
      expect(after.exceptions.some((error) => error instanceof CacheUnlistedModel)).to.eq(false);
      // The after hook is async: its refusal would be a rejected promise, not a recorded exception.
      const rejected = await Promise.all(
        after.returnValues.map((value) => Promise.resolve(value).then(() => false, (error: unknown) => error instanceof CacheUnlistedModel)),
      );
      expect(rejected).to.not.include(true);
    } finally {
      before.restore();
      after.restore();
    }
  });
});
