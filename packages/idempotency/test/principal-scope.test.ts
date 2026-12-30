import 'mocha';
import { expect } from 'chai';
import type { Principal } from '@spinajs/principal';
import { idempotencyPrincipal, isRestrictedPrincipal, isSharedScope } from '../src/index.js';

const user = (extra: Partial<Principal> = {}): Principal => ({ type: 'user', id: 'u1', authenticated: true, source: 'session', attributes: {}, ...extra });

const authn = (impersonator?: { type: string; id: string }) => ({ method: 'password', strategy: 'local', assurance: 'aal1' as const, mfa: [], authenticatedAt: new Date(0), ...(impersonator ? { impersonator } : {}) });

describe('idempotency principal scope', () => {
  it('keeps the principal key of an unrestricted principal, the scope of earlier records', () => {
    expect(isRestrictedPrincipal(user())).to.eq(false);
    expect(idempotencyPrincipal(user())).to.eq('user:u1');
    expect(idempotencyPrincipal(user({ authn: authn() }))).to.eq('user:u1');
  });

  it('gives every restricted credential of one identity a scope of its own', () => {
    const scopes = [
      user(),
      user({ ceiling: { roles: ['viewer'] } }),
      user({ ceiling: { roles: ['editor'] } }),
      user({ ceiling: { permissions: ['file:read'] } }),
      user({ authn: authn({ type: 'user', id: 'admin' }) }),
      user({ authn: authn({ type: 'user', id: 'other-admin' }) }),
      user({ onBehalfOf: user({ id: 'u2' }) }),
      user({ onBehalfOf: user({ id: 'u2' }), delegation: 'inherit' }),
      user({ companions: [{ type: 'user', id: 'alice' }] }),
      { type: 'link', id: 'L1', authenticated: true, source: 'link', attributes: {}, ceiling: { resources: [{ type: 'item' }] } } as Principal,
      { type: 'link', id: 'L1', authenticated: true, source: 'link', attributes: {}, ceiling: { resources: [{ type: 'item' }] }, companions: [{ type: 'user', id: 'alice' }] } as Principal,
    ].map(idempotencyPrincipal);

    expect(new Set(scopes).size).to.eq(scopes.length);
  });

  it('marks a link bearer restricted even without a ceiling', () => {
    expect(isRestrictedPrincipal({ type: 'link', id: 'L1', authenticated: true, source: 'link', attributes: {} })).to.eq(true);
  });

  it('does not depend on the order of companions or ceiling roles', () => {
    const a = user({ ceiling: { roles: ['a', 'b'] }, companions: [{ type: 'user', id: 'x' }, { type: 'user', id: 'y' }] });
    const b = user({ ceiling: { roles: ['b', 'a'] }, companions: [{ type: 'user', id: 'y' }, { type: 'user', id: 'x' }] });
    expect(idempotencyPrincipal(a)).to.eq(idempotencyPrincipal(b));
  });
});

describe('idempotency principal vectors', () => {
  it('keeps the stored text of every restriction, alone and together', () => {
    const everything = user({
      ceiling: { roles: ['b', 'a', 'a'], permissions: [], resources: [{ type: 'file', id: '1' }, { type: 'file' }], expiresAt: new Date(5), reason: 'scope' },
      onBehalfOf: user({ id: 'u2', ceiling: { permissions: ['file:read'] } }),
      delegation: 'inherit',
      authn: authn({ type: 'user', id: 'admin' }),
      companions: [{ type: 'user', id: 'y' }, { type: 'a:b', id: 'x' }],
    });
    const vectors: [Principal, string][] = [
      [user(), 'user:u1'],
      [user({ type: 'a:b%' }), 'a%3Ab%25:u1'],
      [user({ authn: authn(), companions: [], delegation: 'inherit' }), 'user:u1'],
      [user({ authn: { ...authn(), tenant: 'acme', assurance: 'aal2', mfa: ['totp'] } }), 'user:u1'],
      [user({ ceiling: {} }), '["user:u1","[null,null,null,null,null]",null,null,null,null]'],
      [user({ ceiling: { permissions: ['file:read'] } }), '["user:u1","[null,[\\"file:read\\"],null,null,null]",null,null,null,null]'],
      [user({ onBehalfOf: user({ id: 'u2' }) }), '["user:u1","","user:u2","intersect",null,null]'],
      [user({ onBehalfOf: user({ id: 'u2' }), delegation: 'inherit' }), '["user:u1","","user:u2","inherit",null,null]'],
      [user({ authn: authn({ type: 'user', id: 'admin' }) }), '["user:u1","",null,null,"user:admin",null]'],
      [user({ companions: [{ type: 'user', id: 'y' }, { type: 'user', id: 'x' }] }), '["user:u1","",null,null,null,["user:x","user:y"]]'],
      [user({ type: 'link', id: 'L1' }), '["link:L1","",null,null,null,null]'],
      [
        everything,
        '["user:u1","[[\\"a\\",\\"b\\"],[],[\\"[\\\\\\"file\\\\\\",\\\\\\"1\\\\\\"]\\",\\"[\\\\\\"file\\\\\\",null]\\"],5,\\"scope\\"]","[\\"user:u2\\",\\"[null,[\\\\\\"file:read\\\\\\"],null,null,null]\\",null,null,null,null]","inherit","user:admin",["a%3Ab:x","user:y"]]',
      ],
    ];
    for (const [principal, text] of vectors) expect(idempotencyPrincipal(principal)).to.eq(text);
  });
});

describe('isSharedScope', () => {
  const link = (extra: Partial<Principal> = {}): Principal => ({ type: 'link', id: 'L1', authenticated: true, source: 'link', attributes: {}, ceiling: { resources: [{ type: 'item' }] }, ...extra });

  it('holds for no principal, an unauthenticated one and a link bearer without a signed-in companion', () => {
    expect(isSharedScope(undefined)).to.eq(true);
    expect(isSharedScope({ authenticated: false } as Principal)).to.eq(true);
    expect(isSharedScope(link())).to.eq(true);
    expect(isSharedScope(link({ companions: [] }))).to.eq(true);
  });

  it('does not hold for a link with a companion nor for a signed-in user', () => {
    expect(isSharedScope(link({ companions: [{ type: 'user', id: 'alice' }] }))).to.eq(false);
    expect(isSharedScope(user())).to.eq(false);
    expect(isSharedScope(user({ ceiling: { roles: ['viewer'] } }))).to.eq(false);
  });
});
