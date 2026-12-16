import 'mocha';
import { expect } from 'chai';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { AuthnAudit } from '@spinajs/authn/audit';
import type { AuthnContext, Credentials, IdentityRef, TokenCreateOptions, TokenCreateResult } from '@spinajs/authn/contracts';
import { FakeIdentityStore, RecordingEventListener } from '@spinajs/authn-testing';

import '../../src/generator.js';
import { AccessToken } from '../../src/models/AccessToken.js';
import { DbTokenService } from '../../src/service/index.js';
import { bootV3Db, insertUserRow, shutdownV3Db } from './db.js';
import { tokenServiceOver, tokenStrategyOver } from './services.js';

const NOW = new Date('2026-10-03T10:00:00.000Z');
const DAY = 86_400_000;
const ctx = (): AuthnContext => ({ now: NOW, purpose: 'request' });
const bearer = (token: string): Credentials => ({ kind: 'bearer', token });
const inScope = <T>(scope: unknown, fn: () => Promise<T>): Promise<T> => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).run({ Tenant: scope }, fn);
const tenant = (id: string) => ({ kind: 'tenant', tenant: { id } });

type Ok = Extract<TokenCreateResult, { ok: true }>;

class TenantTokenSink extends RecordingEventListener {}

describe('API tokens bound to a tenant', function () {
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
    tokens = await tokenServiceOver({ identities, auditor: AuthnAudit.over([new TenantTokenSink()]) });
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

  it('binds a token to the tenant scope it is created in, and answers it from validate and the strategy', async () => {
    const a = await owner();
    const t = await inScope(tenant('acme'), () => pat(a));

    expect(t.record.tenant).to.equal('acme');
    expect((await AccessToken.where('Uuid', t.record.id).firstOrFail()).Tenant).to.equal('acme');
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

    expect(outside.record).to.not.have.property('tenant');
    expect(malformed.record).to.not.have.property('tenant');
    expect((await tokens.validate(malformed.plaintext, ctx())).ok, 'a malformed scope stores nothing').to.equal(true);
    expect(across.record.tenant).to.equal('*');
    const strategy = tokenStrategyOver(tokens);
    await strategy.resolve();
    expect(await strategy.verify(bearer(outside.plaintext), ctx())).to.not.have.property('tenant');
  });

  it('keeps the binding when the token is rotated', async () => {
    const a = await owner();
    const t = await inScope(tenant('acme'), () => pat(a));
    const rotated = await inScope(tenant('acme'), () => tokens.rotate(a, t.record.id, ctx()));
    if (!rotated.ok) throw new Error('not rotated');

    expect(rotated.token.tenant).to.equal('acme');
    const v = await tokens.validate(rotated.plaintext, ctx());
    expect(v.ok && v.token.tenant).to.equal('acme');
  });

  it('refuses a token whose stored tenant is no tenant id', async () => {
    const a = await owner();
    const t = await pat(a);
    await AccessToken.update({ Tenant: 'Not A Tenant' }).where('Uuid', t.record.id);

    expect(await tokens.validate(t.plaintext, ctx())).to.deep.equal({ ok: false, reason: 'invalid_credentials' });
  });
});
