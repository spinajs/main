import { DI } from '@spinajs/di';
import { MemorySessionStore } from '../src/index.js';
import { runSessionProviderConformance } from '../src/testing/index.js';
import type { IConformanceExpiration } from '../src/testing/index.js';
import { uncacheOwned, withSessionConfig } from './support.js';

describe('MemorySessionStore', () => {
  after(() => {
    uncacheOwned();
  });

  const makeProvider = async (expiration: IConformanceExpiration) => {
    await withSessionConfig({ authn: { session: { service: 'MemorySessionStore', expiration } } });
    return DI.resolve(MemorySessionStore);
  };
  runSessionProviderConformance(makeProvider);
});
