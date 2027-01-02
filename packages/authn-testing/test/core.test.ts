import 'mocha';
// Only the two published entry points: what the harness of a login package builds on.
import type { Credentials, IdentityRef } from '@spinajs/authn/contracts';
import { createTestAuthn } from '../src/core.js';
import { FakeIdentityStore, FakeMfaStep, FakeStrategy, KIT_ATTRIBUTES, MemoryPasswordCredentialStore, UnsupportedConfig, fakeSeedPort, runAuthnBehaviour } from '../src/index.js';
import type { Facet, Harness, HarnessContext } from '../src/index.js';

const attributedId = (c: Credentials): IdentityRef | undefined => (c as unknown as { id?: IdentityRef }).id;

const attributed = (kind: string, interactive: boolean): FakeStrategy =>
  new FakeStrategy({
    name: kind,
    kinds: [kind],
    interactive,
    keys: (c, ctx) => [
      { kind: 'account', value: `attr:${attributedId(c)?.id}` },
      { kind: 'account-ip', value: `attr:${attributedId(c)?.id}|${ctx.ip ?? ''}` },
    ],
    verify: (c) => {
      const id = attributedId(c);
      return id ? { ok: true, identity: id, method: 'kit', attributes: KIT_ATTRIBUTES } : { ok: false, reason: 'invalid_credentials' };
    },
  });

async function coreHarness(ctx: HarnessContext): Promise<Harness> {
  const unsupported = Object.keys(ctx.config.authn ?? {}).filter((k) => k !== 'throttle' && k !== 'session');
  if (ctx.config.env || unsupported.length > 0) {
    throw new UnsupportedConfig(unsupported.map((k) => `authn.${k}`));
  }
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const step = new FakeMfaStep();
  const strategies = [FakeStrategy.password({ identities, passwords }), attributed('kit-attributed-login', true), attributed('kit-attributed-request', false)];
  const authn = await createTestAuthn({ identities, strategies, steps: [step], config: { authn: ctx.config.authn, http: ctx.config.http } });
  return {
    ...authn,
    seed: fakeSeedPort(identities, passwords),
    spy: { verifyCalls: () => strategies.reduce((n, s) => n + s.verifyCalls.length, 0) },
    attributed: { credentials: async (mode, id) => ({ kind: mode === 'interactive' ? 'kit-attributed-login' : 'kit-attributed-request', id }) },
    mfa: { step, enrol: async (id) => step.enrol(id), code: async (id) => step.nextCode(id) },
  };
}

const FACETS: Facet[] = ['A02/core', 'A05/core', 'A05/store', 'A06/core', 'A06/store', 'A07/store', 'A08/store', 'A09/store', 'A09/core'];

runAuthnBehaviour(['A02', 'A05', 'A06', 'A07', 'A08', 'A09'], coreHarness, { title: 'createTestAuthn: the login service an application runs, over the fakes', facets: FACETS, claim: FACETS });
