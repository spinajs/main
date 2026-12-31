import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { SqlDbTimeSource } from '../src/index.js';
import { bootTestEnv } from './support/env.js';

describe('database time', () => {
  it('reads sqlite time in epoch milliseconds', async () => {
    await bootTestEnv();
    const ms = await DI.resolve(SqlDbTimeSource).read();
    expect(Math.abs(ms - Date.now())).to.be.lessThan(5000);
  });
});
