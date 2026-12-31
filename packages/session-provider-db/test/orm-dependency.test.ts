import 'mocha';
import { expect } from 'chai';
import { PendingMigrationsException } from '@spinajs/orm';
import { bootStoreAlone, disposeStore } from './support.js';

describe('db session provider and the Orm', function () {
  this.timeout(30000);

  after(async () => {
    await disposeStore();
  });

  it('refuses to start on a database with pending migrations', async () => {
    const error: unknown = await bootStoreAlone().then(
      () => undefined,
      (err: unknown) => err,
    );

    expect(error).to.be.instanceOf(PendingMigrationsException);
  });
});
