import * as chai from 'chai';
import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import { DecisionLog, DecisionLogTap, FALSE } from '@spinajs/authz';
import type { Decision, DecisionRecord, DecisionRequest, Principal } from '@spinajs/authz';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };

class Sink extends DecisionLog {
  public readonly records: DecisionRecord[] = [];

  public write(records: DecisionRecord[]): Promise<void> {
    this.records.push(...records);
    return Promise.resolve();
  }
}

const decision: Decision = { allowed: false, permission: 'doc:read', resource: { type: 'doc', id: '1' }, principal: alice, residual: FALSE, fields: { read: [], write: [] }, roles: {}, domain: 'root', id: '0192f0c4-7a10-7c3e-9b2a-1f2e3d4c5b6a' };

const request: DecisionRequest = { principal: alice, permission: 'doc:read', resource: { type: 'doc', id: '1' } };

const acme = { kind: 'tenant', tenant: { id: 'acme' } };
const globex = { kind: 'tenant', tenant: { id: 'globex' } };

const als = (): AsyncLocalStorage<Record<string, unknown>> => DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;

function tapInto(sink: Sink): DecisionLogTap {
  return new DecisionLogTap({ domain: 'root', sink, mode: 'all', allowSampleRate: 0, captureInputs: false, batch: { size: 100, flushMs: 10 }, log: { error: () => undefined } });
}

const decide = (tap: DecisionLogTap, req: DecisionRequest = request): void => tap.onDecision(req, decision, { env: {}, attributes: [], relations: [], modelVersions: {} }, { cached: false, durationMs: 1 });

async function logged(store?: Record<string, unknown>): Promise<DecisionRecord> {
  const sink = new Sink();
  const tap = tapInto(sink);
  if (store) als().run(store, () => decide(tap));
  else decide(tap);
  await tap.flush();
  return sink.records[0];
}

describe('decision records and the tenant scope', () => {
  it('carry the tenant of the store, and * across all tenants', async () => {
    expect((await logged({ Tenant: acme })).tenant).to.equal('acme');
    expect((await logged({ Tenant: { kind: 'all', reason: 'report' } })).tenant).to.equal('*');
  });

  it('carry no tenant without a scope, and the inputs hash does not depend on the tenant', async () => {
    const none = await logged();
    const tenant = await logged({ Tenant: acme });

    expect(none).to.not.have.property('tenant');
    expect(tenant.inputsHash).to.equal(none.inputsHash);
  });

  it('carry no tenant for a malformed scope', async () => {
    for (const Tenant of ['acme', { kind: 'tenant', tenant: { id: 'Acme Inc' } }, { kind: 'tenant', tenant: 'acme' }, { kind: 'other', tenant: { id: 'acme' } }, { kind: 'all' }, { kind: 'all', reason: '' }, null]) {
      expect(await logged({ Tenant }), JSON.stringify(Tenant)).to.not.have.property('tenant');
    }
  });

  it('never take the tenant from the request: its env, resource, principal or other store keys', async () => {
    const sink = new Sink();
    const tap = tapInto(sink);
    const named: DecisionRequest = { principal: { ...alice, attributes: { tenant: 'globex' } }, permission: 'doc:read', resource: { type: 'doc', id: 'globex' }, env: { tenant: 'globex', headers: { 'x-tenant': 'globex' } } };
    const store = { tenant: 'globex', TenantId: 'globex', params: { tenant: 'globex' }, body: { tenant: 'globex' } };
    als().run(store, () => decide(tap, named));
    als().run({ ...store, Tenant: acme }, () => decide(tap, named));
    await tap.flush();

    expect(sink.records.map((r) => r.tenant)).to.deep.equal([undefined, 'acme']);
  });

  it('carry the scope of their own check: two tenants in one process, then none', async () => {
    const sink = new Sink();
    const tap = tapInto(sink);
    const later = (store: Record<string, unknown>, ms: number) => new Promise<void>((resolve) => als().run(store, () => setTimeout(() => resolve(decide(tap)), ms)));
    await Promise.all([later({ Tenant: acme }, 10), later({ Tenant: globex }, 1)]);
    als().run({}, () => decide(tap));
    decide(tap);
    await tap.flush();

    expect(sink.records.map((r) => r.tenant)).to.deep.equal(['globex', 'acme', undefined, undefined]);
  });

  it('carry the scope a nested scope, a timer or a microtask started inside one runs in', async () => {
    const sink = new Sink();
    const tap = tapInto(sink);
    await als().run({ Tenant: acme }, async () => {
      const timer = new Promise<void>((resolve) => setTimeout(() => resolve(decide(tap)), 5));
      als().run({ Tenant: { kind: 'all', reason: 'report' } }, () => decide(tap));
      queueMicrotask(() => decide(tap));
      await timer;
    });
    await tap.flush();

    expect(sink.records.map((r) => r.tenant)).to.deep.equal(['*', 'acme', 'acme']);
  });
});
