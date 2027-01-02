import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnFacts, IdentityRef } from '@spinajs/authn/contracts';
import { DefaultSessionIssuer, MemorySessionStore } from '../src/index.js';
import { inScope, uncacheOwned, withSessionConfig } from './support.js';

const alice: IdentityRef = { type: 'user', id: 'alice' };

const facts = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });

const SESSION_CONFIG = { authn: { session: { service: 'MemorySessionStore', expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 }, pendingTtlSeconds: 300 } } };

async function setup() {
  await withSessionConfig(SESSION_CONFIG, [DefaultSessionIssuer, SessionIssuer]);
  const issuer = await DI.resolve(DefaultSessionIssuer);
  await (await DI.resolve(MemorySessionStore)).truncate();
  return issuer;
}

describe('session tenant binding', () => {
  afterEach(() => {
    uncacheOwned([DefaultSessionIssuer, SessionIssuer]);
  });

  it('a session issued with no tenant scope is bound to none, as before', async () => {
    const issuer = await setup();
    const h = await issuer.issue(alice, facts());

    const session = await issuer.restore(h.id);

    expect(session!.facts).to.not.have.property('tenant');
  });

  it('binds a session to the tenant scope it is issued in, and to * across all tenants', async () => {
    const issuer = await setup();
    const inAcme = await inScope('acme', () => issuer.issue(alice, facts()));
    const acrossAll = await inScope('*', () => issuer.issue(alice, facts()));

    expect((await issuer.restore(inAcme.id))!.facts.tenant).to.equal('acme');
    expect((await issuer.restore(acrossAll.id))!.facts.tenant).to.equal('*');
  });

  it('keeps the binding on a rotation with no scope and takes the scope of a rotation inside a tenant', async () => {
    const issuer = await setup();
    const h = await inScope('acme', () => issuer.issue(alice, facts()));

    const kept = await issuer.rotate(h);
    expect((await issuer.restore(kept.id))!.facts.tenant).to.equal('acme');

    const moved = await inScope('globex', () => issuer.rotate(kept));
    expect((await issuer.restore(moved.id))!.facts.tenant).to.equal('globex');
  });

  it('the binding is no session data the application can read or set', async () => {
    const issuer = await setup();
    const h = await inScope('acme', () => issuer.issue(alice, facts()));

    expect([...(await issuer.restore(h.id))!.data.keys()]).to.not.include('authn:tenant');
    let refused: unknown;
    try {
      await issuer.set(h, 'authn:tenant', 'globex');
    } catch (err) {
      refused = err;
    }
    expect(refused).to.be.instanceOf(InvalidArgument);
  });

  it('refuses to elevate a pending session inside another tenant than the one it was issued in', async () => {
    const issuer = await setup();
    const h = await inScope('acme', () => issuer.issue(alice, facts(), { pending: { steps: ['totp'] } }));

    let refused: unknown;
    try {
      await inScope('globex', () => issuer.elevate(h, { mfa: ['totp'] }));
    } catch (err) {
      refused = err;
    }

    expect(refused).to.be.instanceOf(InvalidOperation);
    expect((await issuer.restore((await inScope('acme', () => issuer.elevate(h, { mfa: ['totp'] }))).id))!.facts.tenant).to.equal('acme');
  });
});
