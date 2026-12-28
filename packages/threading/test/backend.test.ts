import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { mutex_acquire, mutex_create, mutex_delete, mutex_get, mutex_release, mutex_renew, mutex_wait } from '../src/index.js';

describe('the mutex functions without a backend', () => {
  const lock = { Name: 'invoices' };

  for (const [name, call] of Object.entries({
    mutex_acquire: () => mutex_acquire(lock),
    mutex_create: () => mutex_create(lock),
    mutex_delete: () => mutex_delete(lock),
    mutex_get: () => mutex_get('invoices'),
    mutex_release: () => mutex_release(lock),
    mutex_renew: () => mutex_renew(lock),
    mutex_wait: () => mutex_wait('invoices'),
  })) {
    it(`${name} says that no Mutex is registered`, () => {
      expect(call).to.throw('Type Mutex is not registered at container');
    });
  }
});

describe('the mutex functions with a bound object', () => {
  const lock = { Name: 'invoices', Locked: false };

  before(() => DI.register({ get: () => Promise.resolve(lock) }).asValue('Mutex'));
  after(() => DI.uncache('Mutex'));

  it('use an object bound under the name of Mutex', async () => {
    expect(await mutex_get('invoices')).to.equal(lock);
  });
});
