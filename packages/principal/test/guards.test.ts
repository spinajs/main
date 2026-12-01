import * as chai from 'chai';
import 'mocha';
import { inspect } from 'node:util';

import { SYSTEM, UNATTENDED, ceilingHash, isAuthnFacts, isCeiling, isPrincipal, isPrincipalRef, isResourceRef } from '../src/index.js';
import type { AuthnFacts, Principal } from '../src/index.js';

const expect = chai.expect;

const user = (id: string, more: Partial<Principal> = {}): Principal => ({ type: 'user', id, authenticated: true, source: 'test', attributes: {}, ...more });
const SIGNED_IN: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: ['totp'], authenticatedAt: new Date(0) };
const NOT_OBJECTS: unknown[] = [undefined, null, 'user:alice', 1, true, [], () => undefined];

function expectAll(guard: (v: unknown) => boolean, expected: boolean, values: readonly unknown[]): void {
  values.forEach((value, i) => expect(guard(value), `#${i} ${inspect(value, { depth: 3 })}`).to.eq(expected));
}

describe('@spinajs/principal guards', () => {
  it('isPrincipalRef wants a text type and a text id', () => {
    expectAll(isPrincipalRef, true, [{ type: 'user', id: 'alice' }, { type: '', id: '' }, SYSTEM, user('alice')]);
    expectAll(isPrincipalRef, false, [...NOT_OBJECTS, {}, { type: 'user' }, { id: 'alice' }, { type: 'user', id: 1 }, { type: 1, id: 'alice' }, { type: 'user', id: null }]);
  });

  it('isResourceRef wants a text type and lets the id be absent', () => {
    expectAll(isResourceRef, true, [{ type: 'file' }, { type: 'file', id: 'f1' }, { type: 'file', id: null }]);
    expectAll(isResourceRef, false, [...NOT_OBJECTS, {}, { id: 'f1' }, { type: 'file', id: 1 }]);
  });

  it('isCeiling accepts what ceilingHash can read and refuses what it would throw on or misread', () => {
    const ceilings = [{}, { roles: [] }, { roles: ['admin'], permissions: ['file:*'], resources: [{ type: 'dir', id: 'd1' }, { type: 'dir' }], expiresAt: new Date(0), reason: 'token' }, { roles: null, permissions: null, resources: null, expiresAt: null, reason: null }];
    expectAll(isCeiling, true, ceilings);
    for (const ceiling of ceilings) expect(() => (isCeiling(ceiling) ? ceilingHash(ceiling) : undefined)).to.not.throw();
    expectAll(isCeiling, false, [...NOT_OBJECTS, { roles: 'admin' }, { roles: [1] }, { permissions: 'file:*' }, { resources: [{ id: 'f1' }] }, { resources: { type: 'dir' } }, { expiresAt: '2027-01-01' }, { expiresAt: 0 }, { reason: 1 }]);
  });

  it('isAuthnFacts checks the method, the strategy, the assurance, the MFA steps and the impersonator', () => {
    expectAll(isAuthnFacts, true, [SIGNED_IN, { ...SIGNED_IN, impersonator: { type: 'user', id: 'root' } }, { ...SIGNED_IN, impersonator: null }, { method: 'token', strategy: 'token', assurance: 'aal1', mfa: [] }]);
    expectAll(isAuthnFacts, false, [...NOT_OBJECTS, {}, { ...SIGNED_IN, method: 1 }, { ...SIGNED_IN, strategy: undefined }, { ...SIGNED_IN, assurance: 2 }, { ...SIGNED_IN, mfa: 1 }, { ...SIGNED_IN, mfa: 'totp' }, { ...SIGNED_IN, mfa: [1] }, { ...SIGNED_IN, impersonator: { id: 'root' } }]);
  });

  it('isPrincipal accepts the principals the sources build', () => {
    expectAll(isPrincipal, true, [
      SYSTEM,
      UNATTENDED,
      user('alice'),
      user('alice', { authenticated: false }),
      user('alice', { authn: SIGNED_IN, ceiling: { roles: ['reader'] }, companions: [{ type: 'user', id: 'bob' }] }),
      user('agent', { onBehalfOf: user('alice', { onBehalfOf: user('bob') }), delegation: 'inherit' }),
      { ...user('alice'), onBehalfOf: null, delegation: null, ceiling: null, authn: null, companions: null },
      { type: 'user', id: 'alice', authenticated: true },
    ]);
  });

  it('isPrincipal refuses a value whose identity or restriction fields have another type, at any depth', () => {
    const alice = user('alice');
    expectAll(isPrincipal, false, [
      ...NOT_OBJECTS,
      { type: 'user', id: 'alice' },
      { type: 'user', id: 1, authenticated: true },
      { ...alice, authenticated: 'true' },
      { ...alice, delegation: 1 },
      { ...alice, ceiling: 'none' },
      { ...alice, ceiling: { roles: 'admin' } },
      { ...alice, authn: { ...SIGNED_IN, mfa: 'totp' } },
      { ...alice, companions: [{ id: 'bob' }] },
      { ...alice, companions: { type: 'user', id: 'bob' } },
      { ...alice, onBehalfOf: { id: 'bob' } },
      { ...alice, onBehalfOf: { type: 'user', id: 'bob', authenticated: true, ceiling: { roles: 'admin' } } },
      { ...alice, onBehalfOf: { ...user('bob'), onBehalfOf: { type: 'user', id: 'carol' } } },
    ]);
  });

  it('isPrincipal refuses a delegation chain that returns to itself, and lets one principal appear on two branches', () => {
    const self: { -readonly [K in keyof Principal]: Principal[K] } = user('alice');
    self.onBehalfOf = self;
    const first: { -readonly [K in keyof Principal]: Principal[K] } = user('alice');
    first.onBehalfOf = user('bob', { onBehalfOf: first });
    expectAll(isPrincipal, false, [self, first]);

    const bob = user('bob');
    expect(isPrincipal(user('alice', { onBehalfOf: user('agent', { onBehalfOf: bob }), companions: [bob] }))).to.eq(true);
  });
});
