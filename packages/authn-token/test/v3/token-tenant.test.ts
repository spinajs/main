import 'mocha';
import { expect } from 'chai';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeIdentityStore } from '@spinajs/authn-testing';

import '../../src/generator.js';
import { AccessToken } from '../../src/models/AccessToken.js';
import { DbTokenService } from '../../src/service/index.js';
import { useTokenApp } from './app.js';
import { addOwner, bearer, ctx, mint } from './fixtures.js';
import { tokenServiceOver, tokenStrategyOver } from './services.js';

const inScope = <T>(scope: unknown, fn: () => Promise<T>): Promise<T> => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).run({ Tenant: scope }, fn);
const tenant = (id: string) => ({ kind: 'tenant', tenant: { id } });

describe('API tokens bound to a tenant', function () {
  this.timeout(15000);

  let identities: FakeIdentityStore;
  let tokens: DbTokenService;

  useTokenApp();

  beforeEach(async () => {
    identities = new FakeIdentityStore();
    tokens = await tokenServiceOver({ identities });
  });

  const owner = (): Promise<IdentityRef> => addOwner(identities);
  const pat = (o: IdentityRef) => mint(tokens, o);

  it('binds a token to the tenant scope it is created in, and answers it from validate and the strategy', async () => {
    const a = await owner();
    const t = await inScope(tenant('acme'), () => pat(a));

    expect(t.token.tenant).to.equal('acme');
    expect((await AccessToken.where('Uuid', t.token.id).firstOrFail()).Tenant).to.equal('acme');
    const v = await tokens.validate(t.plaintext, ctx());
    expect(v.ok && v.token.tenant).to.equal('acme');
    const strategy = tokenStrategyOver(tokens);
    await strategy.resolve();
    expect(await strategy.verify(bearer(t.plaintext), ctx())).to.include({ ok: true, tenant: 'acme' });
  });

  it("binds none outside a tenant scope or for a malformed id, and '*' across all tenants", async () => {
    const a = await owner();
    const outside = await pat(a);
    const malformed = await inScope(tenant('Not A Tenant'), () => pat(a));
    const across = await inScope({ kind: 'all', reason: 'support' }, () => pat(a));

    expect(outside.token).to.not.have.property('tenant');
    expect(malformed.token).to.not.have.property('tenant');
    expect((await tokens.validate(malformed.plaintext, ctx())).ok, 'a malformed scope stores nothing').to.equal(true);
    expect(across.token.tenant).to.equal('*');
    const strategy = tokenStrategyOver(tokens);
    await strategy.resolve();
    expect(await strategy.verify(bearer(outside.plaintext), ctx())).to.not.have.property('tenant');
  });

  it('keeps the binding when the token is rotated', async () => {
    const a = await owner();
    const t = await inScope(tenant('acme'), () => pat(a));
    const rotated = await inScope(tenant('acme'), () => tokens.rotate(a, t.token.id, ctx()));
    if (!rotated.ok) throw new Error('not rotated');

    expect(rotated.token.tenant).to.equal('acme');
    const v = await tokens.validate(rotated.plaintext, ctx());
    expect(v.ok && v.token.tenant).to.equal('acme');
  });

  it('refuses a token whose stored tenant is no tenant id', async () => {
    const a = await owner();
    const t = await pat(a);
    await AccessToken.update({ Tenant: 'Not A Tenant' }).where('Uuid', t.token.id);

    expect(await tokens.validate(t.plaintext, ctx())).to.deep.include({ ok: false, reason: 'invalid_credentials' });
  });

  it("lists, rotates, updates and revokes inside a tenant only that tenant's tokens", async () => {
    const a = await owner();
    const inAcme = await inScope(tenant('acme'), () => pat(a));
    const inGlobex = await inScope(tenant('globex'), () => pat(a));
    const unbound = await pat(a);

    await inScope(tenant('acme'), async () => {
      expect((await tokens.list(a)).map((r) => r.id)).to.deep.equal([inAcme.token.id]);
      expect(await tokens.rotate(a, inGlobex.token.id, ctx())).to.deep.equal({ ok: false, reason: 'not_found' });
      expect(await tokens.rotate(a, unbound.token.id, ctx())).to.deep.equal({ ok: false, reason: 'not_found' });
      expect(await tokens.update(a, inGlobex.token.id, { name: 'renamed' }, ctx())).to.deep.equal({ ok: false, reason: 'not_found' });
      expect(await tokens.revoke(a, inGlobex.token.id, ctx())).to.equal(false);
    });

    expect((await tokens.validate(inGlobex.plaintext, ctx())).ok, 'the globex token still works').to.equal(true);
    expect((await tokens.list(a)).map((r) => r.id).sort(), 'outside a tenant: every token').to.deep.equal([inAcme.token.id, inGlobex.token.id, unbound.token.id].sort());
    expect(await inScope(tenant('acme'), () => tokens.revoke(a, inAcme.token.id, ctx()))).to.equal(true);
  });

  it('revokeTenant revokes the live tokens of one tenant and no other, and the cached validations with them', async () => {
    // Tenants of its own: the rows other tests leave in the shared database never count.
    const doomed = `doomed-${randomUUID().slice(0, 8)}`;
    const kept = `kept-${randomUUID().slice(0, 8)}`;
    const a = await owner();
    const b = await owner();
    const doomed1 = await inScope(tenant(doomed), () => pat(a));
    const doomed2 = await inScope(tenant(doomed), () => pat(b));
    const other = await inScope(tenant(kept), () => pat(a));
    const across = await inScope({ kind: 'all', reason: 'support' }, () => pat(a));
    const unbound = await pat(a);
    expect((await tokens.validate(doomed1.plaintext, ctx())).ok, 'cached before the revocation').to.equal(true);

    expect(await tokens.revokeTenant(doomed, ctx())).to.equal(2);

    for (const t of [doomed1, doomed2]) expect(await tokens.validate(t.plaintext, ctx())).to.deep.include({ ok: false, reason: 'revoked' });
    for (const t of [other, across, unbound]) expect((await tokens.validate(t.plaintext, ctx())).ok).to.equal(true);
    expect(await tokens.revokeTenant(doomed, ctx()), 'nothing left').to.equal(0);
  });

  it("refuses '*' and a value that is no tenant id", async () => {
    for (const value of ['*', '', 'Not A Tenant', null, undefined] as unknown as string[]) {
      const refused: unknown = await tokens.revokeTenant(value, ctx()).then(() => undefined, (err: unknown) => err);
      expect(refused, String(value)).to.be.instanceOf(InvalidArgument);
    }
  });
});
