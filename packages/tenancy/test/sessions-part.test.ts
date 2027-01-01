import 'mocha';
import { expect } from 'chai';
import { SessionIssuer } from '@spinajs/authn/contracts';
import { DefaultSessionIssuer, MemorySessionStore } from '@spinajs/authn-session';
import { DI } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { TenantDataPart, runAcrossTenants, runInTenant, sweepTenantPart } from '../src/index.js';
import { TenantSessionsPart } from '../src/sessions.js';

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '${message}' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };
const SESSION = { service: 'MemorySessionStore', allowMemoryStore: true, expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 }, pendingTtlSeconds: 300 };
const alice = { type: 'user', id: 'alice' };
const signedIn = () => ({ method: 'password', strategy: 'local', assurance: 'aal1' as const, mfa: [], authenticatedAt: new Date() });
const context = (id: string, state: 'active' | 'deleting') => ({ tenant: { id, slug: `${id}-co`, name: id, state, domains: [], settings: {} }, keep: [] });
const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (err: unknown) => err,
  );

/** A session issuer that binds no session to a tenant. */
class UnboundSessions extends DefaultSessionIssuer {
  public override revokeTenant(): Promise<number> {
    return Promise.reject(new NotSupported('no tenants here'));
  }
}

describe('the sessions part of a deletion', function () {
  this.timeout(30_000);
  let app: TestApp;
  let issuer: DefaultSessionIssuer;

  before(async () => {
    app = await createTestApp({ bootstrap: false, config: { logger: SILENT, tenancy: { registry: 'MemoryTenantRegistry' }, authn: { session: SESSION } } });
    issuer = await DI.resolve(DefaultSessionIssuer);
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await (await DI.resolve(MemorySessionStore)).truncate();
  });

  it('registers on import, first of the parts, and names its import', async () => {
    const parts: unknown = await DI.resolve(Array.ofType(TenantDataPart));
    const part = Array.isArray(parts) ? parts.find((p: unknown) => p instanceof TenantSessionsPart) : undefined;
    expect(part).to.include({ name: 'sessions', order: 10, module: '@spinajs/tenancy/sessions' });
    expect(Object.prototype.hasOwnProperty.call(TenantSessionsPart.prototype, 'sweep')).to.eq(true);
  });

  it('the final pass ends a session issued after the part ran, and then finds none', async () => {
    const part = new TenantSessionsPart();
    const deleting = context('acme', 'deleting');
    await runInTenant('acme', () => part.purge(deleting));
    // a rotation that was in flight: a session of the tenant issued after its part ran
    const late = await runInTenant('acme', () => issuer.issue(alice, signedIn()));
    expect(await runInTenant('acme', () => part.sweep(deleting))).to.eq(1);
    expect(await issuer.restore(late.id)).to.equal(null);
    const later = await runInTenant('acme', () => issuer.issue(alice, signedIn()));
    expect(await runInTenant('acme', () => sweepTenantPart(part, deleting))).to.eq(0);
    expect(await issuer.restore(later.id)).to.equal(null);
    expect(await runInTenant('acme', () => part.sweep(deleting))).to.eq(0);
  });

  it("ends the deleted tenant's sessions at once, and no session of another tenant, of none or across all", async () => {
    const inAcme = await runInTenant('acme', () => issuer.issue(alice, signedIn()));
    const inGlobex = await runInTenant('globex', () => issuer.issue(alice, signedIn()));
    const unbound = await issuer.issue(alice, signedIn());
    const acrossAll = await runAcrossTenants('support', () => issuer.issue(alice, signedIn()));
    expect(await issuer.restore(inAcme.id)).to.not.equal(null);

    await runInTenant('acme', () => new TenantSessionsPart().purge(context('acme', 'deleting')));

    expect(await issuer.restore(inAcme.id)).to.equal(null);
    expect(await issuer.restore(inGlobex.id)).to.not.equal(null);
    expect(await issuer.restore(unbound.id)).to.not.equal(null);
    expect(await issuer.restore(acrossAll.id)).to.not.equal(null);
  });

  it('refuses a tenant that is not deleting, or another scope', async () => {
    const inAcme = await runInTenant('acme', () => issuer.issue(alice, signedIn()));
    for (const [scope, ctx] of [
      ['acme', context('acme', 'active')],
      ['globex', context('acme', 'deleting')],
    ] as const) {
      const refused = await failureOf(runInTenant(scope, () => new TenantSessionsPart().purge(ctx)));
      expect(refused).to.be.instanceOf(InvalidOperation);
    }
    expect(await issuer.restore(inAcme.id)).to.not.equal(null);
  });

  it('asks the registered issuer, and stops the deletion at this part when it cannot end the sessions of a tenant', async () => {
    DI.register(UnboundSessions).as(SessionIssuer);
    DI.uncache(SessionIssuer);
    try {
      const deleting = context('acme', 'deleting');
      expect(await failureOf(runInTenant('acme', () => new TenantSessionsPart().purge(deleting)))).to.be.instanceOf(NotSupported);
      expect(await failureOf(runInTenant('acme', () => sweepTenantPart(new TenantSessionsPart(), deleting)))).to.be.instanceOf(NotSupported);
    } finally {
      DI.unregister(UnboundSessions);
      DI.uncache(SessionIssuer);
    }
  });

  it('names the missing issuer when no session package is imported', async () => {
    DI.unregister(DefaultSessionIssuer);
    DI.uncache(SessionIssuer);
    try {
      const refused = await failureOf(runInTenant('acme', () => new TenantSessionsPart().purge(context('acme', 'deleting'))));
      expect(refused).to.be.instanceOf(Error).with.property('message').that.includes('SessionIssuer is not registered');
    } finally {
      DI.register(DefaultSessionIssuer).as(SessionIssuer);
      DI.uncache(SessionIssuer);
    }
  });

  it('stops the deletion at this part when the store fails to end the sessions', async () => {
    const store = await DI.resolve(MemorySessionStore);
    const inAcme = await runInTenant('acme', () => issuer.issue(alice, signedIn()));
    const down = new Error('the store is down');
    store.deleteByTenant = () => Promise.reject(down);
    try {
      const deleting = context('acme', 'deleting');
      expect(await failureOf(runInTenant('acme', () => new TenantSessionsPart().purge(deleting)))).to.equal(down);
      expect(await failureOf(runInTenant('acme', () => sweepTenantPart(new TenantSessionsPart(), deleting)))).to.equal(down);
    } finally {
      Reflect.deleteProperty(store, 'deleteByTenant');
    }
    expect(await issuer.restore(inAcme.id)).to.not.equal(null);
  });
});
