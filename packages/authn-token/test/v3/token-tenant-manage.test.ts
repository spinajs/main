import 'mocha';
import { expect } from 'chai';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { AuthnAudit } from '@spinajs/authn/audit';
import type { AuthnContext, IdentityRef, TokenCreateOptions, TokenCreateResult } from '@spinajs/authn/contracts';
import { FakeIdentityStore, RecordingEventListener } from '@spinajs/authn-testing';

import '../../src/generator.js';
import { DbTokenService } from '../../src/service/index.js';
import { bootV3Db, insertUserRow, shutdownV3Db } from './db.js';
import { tokenServiceOver } from './services.js';

const NOW = new Date('2026-10-03T10:00:00.000Z');
const DAY = 86_400_000;
const ctx = (): AuthnContext => ({ now: NOW, purpose: 'request' });
const inScope = <T>(scope: unknown, fn: () => Promise<T>): Promise<T> => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).run({ Tenant: scope }, fn);
const tenant = (id: string) => ({ kind: 'tenant', tenant: { id } });

type Ok = Extract<TokenCreateResult, { ok: true }>;

class ManageTokenSink extends RecordingEventListener {}

describe('managing tokens inside a tenant', function () {
  this.timeout(15000);

  let identities: FakeIdentityStore;
  let tokens: DbTokenService;

  before(async () => {
    await bootV3Db();
  });

  after(async () => {
    await shutdownV3Db();
  });

  beforeEach(async () => {
    identities = new FakeIdentityStore();
    tokens = await tokenServiceOver({ identities, auditor: AuthnAudit.over([new ManageTokenSink()]) });
  });

  async function owner(): Promise<IdentityRef> {
    const ref = identities.add({ login: randomUUID() });
    await insertUserRow(ref.id);
    return ref;
  }

  async function pat(o: IdentityRef): Promise<Ok> {
    const opts: TokenCreateOptions = { name: 'pat', kind: 'pat', expiresAt: new Date(NOW.getTime() + DAY) };
    const r = await tokens.create(o, opts, ctx());
    if (!r.ok) throw new Error(`not minted: ${JSON.stringify(r)}`);
    return r;
  }

  it("lists, rotates, updates and revokes inside a tenant only that tenant's tokens", async () => {
    const a = await owner();
    const inAcme = await inScope(tenant('acme'), () => pat(a));
    const inGlobex = await inScope(tenant('globex'), () => pat(a));
    const unbound = await pat(a);

    await inScope(tenant('acme'), async () => {
      expect((await tokens.list(a)).map((r) => r.id)).to.deep.equal([inAcme.record.id]);
      expect(await tokens.rotate(a, inGlobex.record.id, ctx())).to.deep.equal({ ok: false, reason: 'not_found' });
      expect(await tokens.rotate(a, unbound.record.id, ctx())).to.deep.equal({ ok: false, reason: 'not_found' });
      expect(await tokens.update(a, inGlobex.record.id, { name: 'renamed' }, ctx())).to.deep.equal({ ok: false, reason: 'not_found' });
      expect(await tokens.revoke(a, inGlobex.record.id, ctx())).to.equal(false);
    });

    expect((await tokens.validate(inGlobex.plaintext, ctx())).ok, 'the globex token still works').to.equal(true);
    expect((await tokens.list(a)).map((r) => r.id).sort(), 'outside a tenant: every token').to.deep.equal([inAcme.record.id, inGlobex.record.id, unbound.record.id].sort());
    expect(await inScope(tenant('acme'), () => tokens.revoke(a, inAcme.record.id, ctx()))).to.equal(true);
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

    for (const t of [doomed1, doomed2]) expect(await tokens.validate(t.plaintext, ctx())).to.deep.equal({ ok: false, reason: 'revoked' });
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
