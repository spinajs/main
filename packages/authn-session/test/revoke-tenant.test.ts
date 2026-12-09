import { expect } from 'chai';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnFacts, IdentityRef } from '@spinajs/authn/contracts';
import { DefaultSessionIssuer, MemorySessionStore } from '../src/index.js';
import { uncacheOwned, withSessionConfig } from './support.js';

const alice: IdentityRef = { type: 'user', id: 'alice' };
const facts = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
const SESSION_CONFIG = { authn: { session: { service: 'MemorySessionStore', expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 }, pendingTtlSeconds: 300 } } };
const inScope = <T>(scope: unknown, fn: () => Promise<T>): Promise<T> => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).run({ Tenant: scope }, fn);
const tenant = (id: string) => ({ kind: 'tenant', tenant: { id } });

describe('revoking the sessions of a tenant', () => {
  afterEach(() => {
    uncacheOwned([DefaultSessionIssuer, SessionIssuer]);
  });

  it('ends every session issued or rotated into the tenant, and no other one', async () => {
    await withSessionConfig(SESSION_CONFIG, [DefaultSessionIssuer, SessionIssuer]);
    const issuer = await DI.resolve(DefaultSessionIssuer);
    const store = await DI.resolve(MemorySessionStore);
    await store.truncate();

    const inAcme = await inScope(tenant('acme'), () => issuer.issue(alice, facts()));
    const rotatedIn = await inScope(tenant('acme'), async () => issuer.rotate(await issuer.issue(alice, facts())));
    const inGlobex = await inScope(tenant('globex'), () => issuer.issue(alice, facts()));
    const unbound = await issuer.issue(alice, facts());
    const acrossAll = await inScope({ kind: 'all', reason: 'support' }, () => issuer.issue(alice, facts()));

    expect((await store.listBySubject(alice)).map((s) => s.Tenant).sort(), 'no row is bound to *').to.deep.equal(['acme', 'acme', 'globex', undefined, undefined]);

    expect(await issuer.revokeTenant('acme')).to.equal(2);

    expect(await issuer.restore(inAcme.id)).to.equal(null);
    expect(await issuer.restore(rotatedIn.id)).to.equal(null);
    expect(await issuer.restore(inGlobex.id)).to.not.equal(null);
    expect(await issuer.restore(unbound.id)).to.not.equal(null);
    expect(await issuer.restore(acrossAll.id)).to.not.equal(null);

    expect(await issuer.revokeTenant('acme'), 'nothing left').to.equal(0);
    const late = await inScope(tenant('acme'), () => issuer.issue(alice, facts()));
    expect(await issuer.revokeTenant('acme'), 'a session issued after the first call').to.equal(1);
    expect(await issuer.restore(late.id)).to.equal(null);
  });

  it("refuses '*' and a value that is no tenant id before the store sees it", async () => {
    await withSessionConfig(SESSION_CONFIG, [DefaultSessionIssuer, SessionIssuer]);
    const issuer = await DI.resolve(DefaultSessionIssuer);
    const store = await DI.resolve(MemorySessionStore);
    const reached: unknown[] = [];
    store.deleteByTenant = (tenant: string) => {
      reached.push(tenant);
      return Promise.resolve(0);
    };
    try {
      for (const value of ['*', '', 'Not A Tenant', null, undefined] as unknown as string[]) {
        const refused: unknown = await issuer.revokeTenant(value).then(
          () => undefined,
          (err: unknown) => err,
        );
        expect(refused, String(value)).to.be.instanceOf(InvalidArgument);
      }
      expect(reached).to.deep.equal([]);
    } finally {
      Reflect.deleteProperty(store, 'deleteByTenant');
    }
  });
});
