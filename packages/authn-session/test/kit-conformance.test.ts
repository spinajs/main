import { runSessionIssuerConformance } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';
import { sessionKitHarness } from './kit-harness.js';
import { bootIssuer, rowsOf } from './support.js';

runSessionIssuerConformance(
  sessionKitHarness('MemorySessionStore', async (session) => {
    const { issuer, store } = await bootIssuer(session);
    return {
      issuer,
      storage: {
        storedKeys: async () => [...rowsOf(store).keys()],
      },
      dispose: disposeTestApps,
    };
  }),
  { title: 'session issuer conformance (MemorySessionStore)' },
);
