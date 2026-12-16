import * as chai from 'chai';
import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import { AmbientAuditContext, AuditContext, auditContext } from '../src/index.js';

const expect = chai.expect;
const TRACE = '0af7651916cd43dd8448eb211c80319c';

class FixedContext extends AuditContext {
  actor(): string {
    return 'service:billing';
  }
  onBehalfOf(): string | undefined {
    return undefined;
  }
  traceId(): string | undefined {
    return undefined;
  }
  origin(): string | undefined {
    return undefined;
  }
}

describe('AmbientAuditContext', () => {
  const ctx = new AmbientAuditContext();
  const run = <T>(store: Record<string, unknown>, fn: () => T): T => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).run(store, fn);

  it('takes the authz principal first, then the authn one, then the unattended one', () => {
    expect(run({ Principal: { type: 'user', id: 'u1' }, AuthnPrincipal: { type: 'user', id: 'u2' } }, () => ctx.actor())).to.eq('user:u1');
    expect(run({ AuthnPrincipal: { type: 'user', id: 7 } }, () => ctx.actor())).to.eq('user:7');
    expect(run({ AuthnPrincipal: null }, () => ctx.actor())).to.eq('unattended:unattended');
    expect(ctx.actor()).to.eq('unattended:unattended');
  });

  it('names the impersonator, else the principal acted for, else the signed-in person under runAs', () => {
    const impersonated = { type: 'user', id: 'u1', authn: { impersonator: { type: 'user', id: 'admin' } }, onBehalfOf: { type: 'user', id: 'u9' } };
    expect(run({ Principal: impersonated }, () => ctx.onBehalfOf())).to.eq('user:admin');
    expect(run({ Principal: { type: 'agent', id: 'a1', onBehalfOf: { type: 'user', id: 'u9' } } }, () => ctx.onBehalfOf())).to.eq('user:u9');
    expect(run({ Principal: { type: 'system', id: 'system' }, AuthnPrincipal: { type: 'user', id: 'u1' } }, () => ctx.onBehalfOf())).to.eq('user:u1');
    expect(run({ Principal: { type: 'user', id: 'u1' }, AuthnPrincipal: { type: 'user', id: 'u1' } }, () => ctx.onBehalfOf())).to.eq(undefined);
    expect(run({ AuthnPrincipal: { type: 'user', id: 'u1' } }, () => ctx.onBehalfOf())).to.eq(undefined);
    expect(run({ Principal: { type: 'user', id: 'u1' } }, () => ctx.onBehalfOf())).to.eq(undefined);
    expect(ctx.onBehalfOf()).to.eq(undefined);
  });

  it('keeps only a W3C trace id', () => {
    expect(run({ traceId: TRACE }, () => ctx.traceId())).to.eq(TRACE);
    expect(run({ traceId: 'not-a-trace' }, () => ctx.traceId())).to.eq(undefined);
  });

  it('takes the client address under the name authn reads, else the one http resolved', () => {
    expect(run({ ClientIp: '10.0.0.1', realIp: '10.0.0.2' }, () => ctx.origin())).to.eq('10.0.0.1');
    expect(run({ realIp: '10.0.0.2' }, () => ctx.origin())).to.eq('10.0.0.2');
    expect(ctx.origin()).to.eq(undefined);
  });

  it('falls back to the address http resolved when the one under authn\'s name is empty', () => {
    expect(run({ ClientIp: '', realIp: '10.0.0.2' }, () => ctx.origin())).to.eq('10.0.0.2');
  });

  it("names the store's tenant scope: the tenant id, * across all tenants, nothing without one or for a malformed one", () => {
    expect(run({ Tenant: { kind: 'tenant', tenant: { id: 'acme' } } }, () => ctx.tenant())).to.eq('acme');
    expect(run({ Tenant: { kind: 'all', reason: 'nightly billing' } }, () => ctx.tenant())).to.eq('*');
    expect(run({}, () => ctx.tenant())).to.eq(undefined);
    expect(ctx.tenant()).to.eq(undefined);
    expect(run({ Tenant: { kind: 'tenant', tenant: { id: 'Acme Inc' } } }, () => ctx.tenant())).to.eq(undefined);
    expect(run({ Tenant: 'acme' }, () => ctx.tenant())).to.eq(undefined);
    expect(run({ Tenant: { kind: 'other', tenant: { id: 'acme' } } }, () => ctx.tenant())).to.eq(undefined);
    expect(run({ Tenant: { kind: 'all', reason: '' } }, () => ctx.tenant())).to.eq(undefined);
  });

  it('reads the tenant only from the scope, never from request data under another name', () => {
    const request = { tenant: 'globex', TenantId: 'globex', headers: { 'x-tenant': 'globex' }, body: { tenant: 'globex' }, params: { tenant: 'globex' } };
    expect(run(request, () => ctx.tenant())).to.eq(undefined);
    expect(run({ ...request, Tenant: { kind: 'tenant', tenant: { id: 'acme' } } }, () => ctx.tenant())).to.eq('acme');
  });

  it('names the scope each read runs in: nested scopes, timers started inside one, and none after one', async () => {
    const acme = { kind: 'tenant', tenant: { id: 'acme' } };
    const later = (): Promise<string | undefined> => new Promise((resolve) => setTimeout(() => resolve(ctx.tenant()), 5));
    const seen = await run({ Tenant: acme }, async () => {
      const timer = later();
      const nested = run({ Tenant: { kind: 'all', reason: 'report' } }, () => ctx.tenant());
      return [ctx.tenant(), nested, await timer, ctx.tenant()];
    });
    expect(seen).to.deep.eq(['acme', '*', 'acme', 'acme']);
    expect(run({}, () => ctx.tenant())).to.eq(undefined);
  });

  it('takes the id of the allowing decision authz left on the store', () => {
    const id = '0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b';
    expect(run({ AuthzDecision: { id, allowed: true } }, () => ctx.decisionId())).to.eq(id);
    expect(run({ AuthzDecision: { allowed: true } }, () => ctx.decisionId())).to.eq(undefined);
    expect(run({ AuthzDecision: { id: 'not-a-uuid' } }, () => ctx.decisionId())).to.eq(undefined);
    expect(run({ AuthzDecision: id, decisionId: id }, () => ctx.decisionId())).to.eq(undefined);
    expect(ctx.decisionId()).to.eq(undefined);
  });

  it('takes the scoped idempotency key http or sockets left on the store', () => {
    const key = 'a'.repeat(64);
    expect(run({ IdempotencyKey: key }, () => ctx.idempotencyKey())).to.eq(key);
    expect(run({ IdempotencyKey: 'order-2026-12-15-jan' }, () => ctx.idempotencyKey())).to.eq(undefined);
    expect(run({ IdempotencyKey: 'A'.repeat(64) }, () => ctx.idempotencyKey())).to.eq(undefined);
    expect(run({ headers: { 'idempotency-key': key } }, () => ctx.idempotencyKey())).to.eq(undefined);
    expect(ctx.idempotencyKey()).to.eq(undefined);
  });
});

describe('auditContext()', () => {
  it('answers the registered context, else the ambient one', async () => {
    expect(auditContext()).to.be.instanceOf(AmbientAuditContext);
    const snapshot = DI.RootContainer.snapshot();
    try {
      DI.register(FixedContext).as(AuditContext);
      expect(auditContext().actor()).to.eq('service:billing');
      expect(auditContext(DI.RootContainer.child()).actor()).to.eq('service:billing');
    } finally {
      await DI.RootContainer.restore(snapshot);
    }
  });
});
