import { DI } from '@spinajs/di';
import { runSessionProviderConformance } from '../src/testing/index.js';
import type { IConformanceExpiration } from '../src/testing/index.js';
import { RacedStore, uncacheOwned, withSessionConfig } from './support.js';

describe('MemorySessionStore', () => {
  after(() => {
    uncacheOwned();
  });

  const makeProvider = async (expiration: IConformanceExpiration) => {
    await withSessionConfig({ authn: { session: { service: 'MemorySessionStore', expiration } } });
    return DI.resolve(RacedStore);
  };
  runSessionProviderConformance(makeProvider, {
    interleave: (store, between) => {
      (store as RacedStore).beforeWrite = [...between];
    },
  });
});
