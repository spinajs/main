import 'mocha';
import { expect } from 'chai';
import { FakeIdentityStore, MemoryLinkStore, generateKeyPair, jwkOf, signCompactJws } from '@spinajs/authn-testing';
import { createTestAuthn } from '@spinajs/authn-testing/core';
import { disposeTestApps } from '@spinajs/testing';

import { JwtBearerStrategy } from '../../src/jwt/JwtBearerStrategy.js';

const ISSUER = 'https://idp.login.test';
const AUDIENCE = 'login-api';
const PROVIDER = `jwt:${ISSUER}`;

interface Switches {
  /** `authn.linking.jit` */
  readonly everywhere?: boolean;
  /** `linking.jit` of the issuer */
  readonly issuer?: boolean;
}

/** The login service over the strategy, and a login with a token of `sub`. */
async function world({ everywhere = false, issuer = false }: Switches = {}) {
  const key = generateKeyPair('EdDSA');
  const identities = new FakeIdentityStore({ jit: everywhere });
  const links = new MemoryLinkStore();
  const { service } = await createTestAuthn({
    identities,
    links,
    strategies: [{ name: 'jwt', service: JwtBearerStrategy.name }],
    config: {
      authn: {
        linking: { jit: everywhere, byVerifiedEmail: false },
        jwt: { issuers: [{ issuer: ISSUER, audience: AUDIENCE, keys: [jwkOf(key)], algorithms: ['EdDSA'], provider: PROVIDER, linking: { jit: issuer } }] },
      },
    },
  });
  const login = (sub: string) => {
    const now = new Date();
    const iat = Math.floor(now.getTime() / 1000);
    const token = signCompactJws({ alg: key.alg, kid: key.kid, typ: 'JWT' }, { iss: ISSUER, aud: AUDIENCE, sub, email: 'new@example.test', iat, exp: iat + 300 }, key);
    return service.authenticate({ kind: 'bearer', token }, { now, purpose: 'request' });
  };
  return { identities, links, login };
}

describe('a JWT through the login service', () => {
  afterEach(disposeTestApps);

  it('signs in the identity that its subject is linked to', async () => {
    const w = await world();
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: PROVIDER, subject: 'sub-1' });
    const r = await w.login('sub-1');
    expect(r).to.deep.include({ status: 'success', identity: alice });
  });

  // JIT turned on for an OIDC provider must not create accounts for any subject of a JWT issuer.
  const rows: readonly [string, Switches, 'success' | 'failure'][] = [
    ['no switch', {}, 'failure'],
    ['only the global switch', { everywhere: true }, 'failure'],
    ["only the issuer's switch", { issuer: true }, 'failure'],
    ['both switches', { everywhere: true, issuer: true }, 'success'],
  ];
  for (const [label, switches, status] of rows) {
    it(`an unknown subject with ${label} on: ${status}`, async () => {
      const w = await world(switches);
      const r = await w.login('sub-new');
      expect(r).to.deep.include(status === 'success' ? { status } : { status, reason: 'not_linked' });
      expect(w.identities.calls.provision).to.have.length(status === 'success' ? 1 : 0);
    });
  }
});
