import 'mocha';
import { expect } from 'chai';
import { disposeTestApps } from '@spinajs/testing';
import { MemorySessionIssuer, RecordingEventListener, UnsupportedConfig, runAuthnBehaviour, runStrategyConformance } from '@spinajs/authn-testing';
import type { HarnessContext, StrategySubject } from '@spinajs/authn-testing';

import { oidcHarness } from './support/harness.js';
import { world } from './support/world.js';

const FACETS = ['A02/external', 'A19/oidc', 'A27/oidc'] as const;

describe('authn-oidc under the kit', () => {
  after(disposeTestApps);

  runAuthnBehaviour(['A02', 'A19', 'A27'], oidcHarness, { title: 'authn-oidc: A02, A19, A27', claim: [...FACETS], facets: [...FACETS] });

  runAuthnBehaviour(['A13'], oidcHarness, { title: 'authn-oidc: A13 re-authentication', claim: ['A13/oidc'], facets: ['A13/oidc'] });

  runStrategyConformance(oidcSubject, { title: 'OidcStrategy conformance' });
});

async function oidcSubject(): Promise<StrategySubject> {
  const w = await world();
  await w.links.link({ type: 'user', id: 'conformance-user' }, { provider: 'oidc:corp', subject: 'conf-1' });
  const sessions = new MemorySessionIssuer();
  return {
    strategy: w.strategy,
    valid: () => w.credentials({ claims: { sub: 'conf-1' } }),
    invalid: () => w.credentials({ claims: { sub: 'conf-1' }, tamper: 'wrong-nonce' }),
    // No unknown(): the strategy looks up no account; the core links the external subject.
    secretsOf: (c) => {
      const p = (c as unknown as { payload: { flow: string; query: Record<string, string> } }).payload;
      return [p.flow, p.query.code, p.query.state];
    },
    sessions: { count: async () => (await sessions.storage.storedKeys()).length },
    events: new RecordingEventListener(),
  };
}

describe('authn-oidc behaviour harness', () => {
  it('refuses config it cannot apply', async () => {
    const err = await oidcHarness({ config: { authn: { token: { maxTtlDays: 7 } } } } as unknown as HarnessContext).catch((e: unknown) => e);
    expect(err).to.be.instanceOf(UnsupportedConfig);
  });
});
