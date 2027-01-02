// Facets left pending here, with their owner lanes: A14/http (N8b), A15/core (N8a; tokenHarness has no `service` port).
import 'mocha';
import { runAuthnBehaviour } from '@spinajs/authn-testing';

import { useTokenApp } from './app.js';
import { jwtHarness, tokenHarness } from './harness.js';

describe('authn-token behaviour', () => {
  useTokenApp();

  runAuthnBehaviour(['A14', 'A15'], tokenHarness, { title: 'authn-token: A14, A15', claim: ['A14/token', 'A15/token'] });

  runAuthnBehaviour(['A16'], jwtHarness, { title: 'authn-token: A16', claim: ['A16/jwt'] });

  runAuthnBehaviour(['A38'], (ctx) => tokenHarness(ctx, true), { title: 'authn-token: A38 token hooks', facets: ['A38/token'], claim: ['A38/token'] });
});
