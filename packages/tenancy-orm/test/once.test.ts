import 'mocha';
import { expect } from 'chai';
import { InvalidOperation } from '@spinajs/exceptions';

import { claimProcess } from '../src/once.js';

describe('claimProcess', () => {
  it('refuses a second copy of the package', () => {
    const store = {};
    claimProcess(store, { package: 'first' });
    expect(() => claimProcess(store, { package: 'second' })).to.throw(InvalidOperation, 'tenancy-orm: another copy of @spinajs/tenancy-orm is already loaded in this process; load it once');
  });
});
