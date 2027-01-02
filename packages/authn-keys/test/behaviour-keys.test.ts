import 'mocha';
import { runAuthnBehaviour } from '@spinajs/authn-testing';
import { keysHarness } from './harness.js';

// A17/http belongs to N8b (the routes); it stays pending here.
for (const kind of ['memory', 'sqlite'] as const) {
  runAuthnBehaviour(['A17'], (ctx) => keysHarness(ctx, kind), {
    title: `authn-keys: A17, ${kind} store`,
    facets: ['A17/keys', 'A17/jws', 'A17/core'],
    claim: ['A17/keys', 'A17/jws', 'A17/core'],
    timeoutMs: 30_000,
  });
}
