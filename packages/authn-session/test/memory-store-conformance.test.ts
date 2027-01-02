import { disposeTestApps } from '@spinajs/testing';
import { runSessionProviderConformance } from '../src/testing/index.js';
import { RacedStore, bootSession } from './support.js';

describe('MemorySessionStore', () => {
  after(disposeTestApps);

  runSessionProviderConformance(async (expiration) => (await bootSession({ expiration })).resolve(RacedStore), {
    interleave: (store, between) => {
      (store as RacedStore).beforeWrite = [...between];
    },
  });
});
