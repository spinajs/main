import { expect } from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';
import { disposeTestApps } from '@spinajs/testing';
import { alice, bootIssuer, facts, inScope } from './support.js';

const tenant = (id: string) => ({ kind: 'tenant', tenant: { id } });

describe('revoking the sessions of a tenant', () => {
  afterEach(disposeTestApps);

  it('ends every session issued or rotated into the tenant, and no other one', async () => {
    const { issuer, store } = await bootIssuer();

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
    const { issuer, store } = await bootIssuer();
    const reached: unknown[] = [];
    store.deleteByTenant = (tenant: string) => {
      reached.push(tenant);
      return Promise.resolve(0);
    };
    for (const value of ['*', '', 'Not A Tenant', null, undefined] as unknown as string[]) {
      const refused: unknown = await issuer.revokeTenant(value).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(refused, String(value)).to.be.instanceOf(InvalidArgument);
    }
    expect(reached).to.deep.equal([]);
  });
});
