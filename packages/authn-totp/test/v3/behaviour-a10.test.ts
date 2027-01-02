import 'mocha';
import { runAuthnBehaviour } from '@spinajs/authn-testing';
import { totpHarness } from './harness.js';

// A10/http belongs to N8b (the routes) and is not registered here.
for (const kind of ['memory', 'sqlite'] as const) {
  runAuthnBehaviour(['A10'], (ctx) => totpHarness(ctx, kind), {
    title: `authn-totp: A10, ${kind} store`,
    facets: ['A10/step', 'A10/totp', 'A10/core'],
    claim: ['A10/step', 'A10/totp', 'A10/core'],
    // Mid time step, so the 1 s tick in the throttle case stays in step T and the case proves the throttled attempt
    // did not spend it. The default start (the real time) would make that proof hold only by chance.
    clockStart: new Date('2026-10-04T10:00:15Z'),
    timeoutMs: 30_000,
  });
}
