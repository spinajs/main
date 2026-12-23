import { inspect } from 'node:util';
import { expect } from 'chai';
import 'mocha';
import type { AuthnFacts } from '@spinajs/authn/contracts';

import { signedInInteractively } from '../src/index.js';

const signedIn = (method: string): AuthnFacts => ({ method, strategy: 'kit', assurance: 'aal1', mfa: [], authenticatedAt: new Date('2026-12-01T10:00:00Z') });

describe('signedInInteractively (root export)', () => {
  it('holds for a sign-in with a person at a session', () => {
    for (const method of ['password', 'oidc', 'ldap', 'saml']) expect(signedInInteractively(signedIn(method)), method).to.equal(true);
  });

  it('fails closed for a token, a key and a method it does not know', () => {
    for (const method of ['token', 'jws', 'http-signature', 'jwt', 'kiosk']) expect(signedInInteractively(signedIn(method)), method).to.equal(false);
  });

  it('fails closed for facts that are missing', () => {
    for (const facts of [undefined, null, 'password', {}]) expect(signedInInteractively(facts), inspect(facts)).to.equal(false);
  });

  it('narrows the facts for the caller', () => {
    const facts: unknown = signedIn('oidc');
    if (!signedInInteractively(facts)) throw new Error('an oidc sign-in is interactive');
    expect(facts.strategy).to.equal('kit');
  });
});
