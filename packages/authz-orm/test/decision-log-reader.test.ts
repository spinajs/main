import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';

import { DecisionLogReader, authzStorage } from '@spinajs/authz';
import type { DecisionRecord } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';
import { QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { OrmDriver, QueryBuilder } from '@spinajs/orm';

import { AUDIT_CONNECTION, AuthzDecisionLogFacts_2026_11_06_00_00_00, AuthzDecisionLogTenant_2026_11_26_00_00_00, AuthzDecisionLog_2026_11_04_00_00_00, DECISION_LOG_TABLE, DbDecisionLog, DbDecisionLogReader } from '../src/audit/index.js';
import { TestDb } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const idOf = (n: number): string => `0193a000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const record = (n: number, over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  id: idOf(n),
  at: `2026-12-01T10:00:0${n}.000Z`,
  domain: 'root',
  principal: 'user:alice',
  permission: 'doc:read',
  resource: { type: 'doc', id: `d${n}` },
  allowed: true,
  cached: false,
  policyHash: 'unknown',
  modelVersions: { rbac: 'v1' },
  inputsHash: 'a'.repeat(64),
  ...over,
});

// Ids in time order; two denials, two permissions.
const five = [
  record(1),
  record(2, { allowed: false, reason: 'no_access' }),
  record(3, { permission: 'doc:write' }),
  record(4, { permission: 'doc:write', allowed: false, reason: 'no_access', principal: 'user:bob' }),
  record(5, { domain: 'billing' }),
];

const day = { from: new Date('2026-12-01T00:00:00.000Z'), to: new Date('2026-12-01T23:59:59.999Z') };

const refusal = (builtBy: string): string =>
  `tenancy-orm: ${builtBy} reads or changes the rows of every tenant, which a tenant scope cannot confine; run it outside the tenant scope, or inside runAcrossTenants(reason)`;

// The tenant scope tenancy keeps on the shared request store; identity survives runWithPrincipal's copy of the store.
const ACME = { kind: 'tenant', tenant: { id: 'acme' } };

/**
 * Stands in for tenancy-orm (authz-orm cannot depend on it: tenancy-orm depends on authz-orm). Only while the request
 * store holds tenant acme's scope, it applies tenancy-orm's two rules for rows no tenant model owns: a statement marked
 * `unconfined` is refused, one marked `scopedBy` is confined to the tenant. Outside the scope it changes nothing.
 */
class AcmeScope extends QueryMiddleware {
  afterQueryCreation(): void {}
  beforeQueryExecution(query: QueryBuilder): void {
    if (query.Table !== DECISION_LOG_TABLE || authzStorage().getStore()?.Tenant !== ACME) return;
    if (query.Context.unconfined !== undefined) throw new NotSupported(refusal(query.Context.unconfined));
    const column = query.Context.scopedBy;
    if (column !== undefined && query instanceof SelectQueryBuilder) query.where(column, 'acme');
  }
  afterQueryExecution(): void {}
}

async function withAcmeScope<T>(fn: () => Promise<T>): Promise<T> {
  DI.register(AcmeScope).as(QueryMiddleware);
  DI.uncache(Array.ofType(QueryMiddleware));
  try {
    return await fn();
  } finally {
    DI.unregister(AcmeScope);
    DI.uncache(AcmeScope);
    DI.uncache(Array.ofType(QueryMiddleware));
  }
}

const insideAcme = <T>(fn: () => Promise<T>): Promise<T> => withAcmeScope(() => authzStorage().run({ Tenant: ACME }, fn));

describe('authz-orm DbDecisionLogReader', function () {
  this.timeout(120000);

  let db: TestDb;
  let driver: OrmDriver;
  const reader = new DbDecisionLogReader();
  const migrations = [new AuthzDecisionLog_2026_11_04_00_00_00(), new AuthzDecisionLogFacts_2026_11_06_00_00_00(), new AuthzDecisionLogTenant_2026_11_26_00_00_00()];

  const reset = async (records: DecisionRecord[]) => {
    await migrations[0].down(driver);
    for (const m of migrations) await m.up(driver);
    await db.orm.reloadTableInfo();
    await new DbDecisionLog().write(records);
  };

  const ids = (records: readonly DecisionRecord[]): string[] => records.map((r) => r.id);

  before(async () => {
    db = await TestDb.open();
    driver = db.driver('sqlite');
    db.orm.Connections.set(AUDIT_CONNECTION, driver);
  });

  after(async () => {
    if (!db) return;
    await migrations[0].down(driver);
    db.orm.Connections.delete(AUDIT_CONNECTION);
    await db.close();
  });

  it('is registered as the DecisionLogReader by importing @spinajs/authz-orm/audit', async () => {
    expect(await DI.resolve(DecisionLogReader)).to.be.instanceOf(DbDecisionLogReader);
  });

  describe('list', () => {
    before(() => reset(five));

    it('returns the denied records of the window in id order, as they were written', async () => {
      const denied = await reader.list({ ...day, allowed: false, limit: 10 });
      expect(denied).to.deep.equal([five[1], five[3]]);
    });

    it('returns the allowed records when asked for them', async () => {
      expect(ids(await reader.list({ ...day, allowed: true, limit: 10 }))).to.deep.equal([idOf(1), idOf(3), idOf(5)]);
    });

    it('keeps to the window, both ends included', async () => {
      const window = { from: new Date('2026-12-01T10:00:02.000Z'), to: new Date('2026-12-01T10:00:04.000Z') };
      expect(ids(await reader.list({ ...window, limit: 10 }))).to.deep.equal([idOf(2), idOf(3), idOf(4)]);
      expect(await reader.list({ from: new Date('2026-12-02T00:00:00.000Z'), to: new Date('2026-12-03T00:00:00.000Z'), limit: 10 })).to.deep.equal([]);
    });

    it('filters by principal, permission and domain', async () => {
      expect(ids(await reader.list({ ...day, principal: 'user:bob', limit: 10 }))).to.deep.equal([idOf(4)]);
      expect(ids(await reader.list({ ...day, permission: 'doc:write', limit: 10 }))).to.deep.equal([idOf(3), idOf(4)]);
      expect(ids(await reader.list({ ...day, domain: 'billing', limit: 10 }))).to.deep.equal([idOf(5)]);
    });

    it('pages with limit and afterId', async () => {
      const first = await reader.list({ ...day, limit: 2 });
      expect(ids(first)).to.deep.equal([idOf(1), idOf(2)]);
      const second = await reader.list({ ...day, limit: 2, afterId: first[1].id });
      expect(ids(second)).to.deep.equal([idOf(3), idOf(4)]);
      expect(ids(await reader.list({ ...day, limit: 2, afterId: second[1].id }))).to.deep.equal([idOf(5)]);
    });

    it('refuses a limit outside 1 to 1000 before it reads', async () => {
      for (const limit of [0, 1001, 2.5, Number.NaN]) await expect(reader.list({ ...day, limit }), String(limit)).to.be.rejectedWith(InvalidArgument, /limit/);
      expect(await reader.list({ ...day, limit: 1000 })).to.have.length(5);
    });

    it('refuses a window that is not two valid dates', async () => {
      await expect(reader.list({ from: new Date('nope'), to: day.to, limit: 10 })).to.be.rejectedWith(InvalidArgument, /from/);
    });
  });

  describe('summary', () => {
    before(() => reset(five));

    it('counts the window per permission, allowed and denied', async () => {
      expect(await reader.summary(day)).to.deep.equal({
        total: 5,
        denied: 2,
        byPermission: { 'doc:read': { allowed: 2, denied: 1 }, 'doc:write': { allowed: 1, denied: 1 } },
      });
    });

    it('keeps to the domain and the window', async () => {
      expect(await reader.summary({ ...day, domain: 'billing' })).to.deep.equal({ total: 1, denied: 0, byPermission: { 'doc:read': { allowed: 1, denied: 0 } } });
      expect(await reader.summary({ from: new Date('2026-12-01T10:00:04.000Z'), to: day.to })).to.deep.equal({ total: 2, denied: 1, byPermission: { 'doc:read': { allowed: 1, denied: 0 }, 'doc:write': { allowed: 0, denied: 1 } } });
    });

    it('counts nothing in an empty window', async () => {
      expect(await reader.summary({ from: new Date('2026-12-02T00:00:00.000Z'), to: new Date('2026-12-03T00:00:00.000Z') })).to.deep.equal({ total: 0, denied: 0, byPermission: {} });
    });
  });

  describe('two tenants', () => {
    // globex holds a denied doc:read too: every query below would return it without the tenant confinement.
    const acme = [record(1, { tenant: 'acme' }), record(2, { tenant: 'acme', allowed: false, reason: 'no_access' })];
    const globex = [record(3, { tenant: 'globex', allowed: false, reason: 'no_access' }), record(4, { tenant: 'globex', permission: 'doc:write' })];
    const unscoped = [record(5), record(6, { tenant: '*' })];

    before(() => reset([...acme, ...globex, ...unscoped]));

    it("inside acme, list returns acme's records only", async () => {
      expect(await insideAcme(() => reader.list({ ...day, limit: 10 }))).to.deep.equal(acme);
      expect(ids(await insideAcme(() => reader.list({ ...day, allowed: false, limit: 10 })))).to.deep.equal([idOf(2)]);
    });

    it("inside acme, summary counts acme's records only", async () => {
      expect(await insideAcme(() => reader.summary(day))).to.deep.equal({ total: 2, denied: 1, byPermission: { 'doc:read': { allowed: 1, denied: 1 } } });
    });

    it('inside acme, allScopes is refused by the tenant scope', async () => {
      await expect(insideAcme(() => reader.list({ ...day, limit: 10, allScopes: true }))).to.be.rejectedWith(NotSupported, refusal('DecisionLogReader'));
      await expect(insideAcme(() => reader.summary({ ...day, allScopes: true }))).to.be.rejectedWith(NotSupported, refusal('DecisionLogReader'));
    });

    it("outside a tenant scope, a read with or without allScopes returns every tenant's records", async () => {
      const all = [...acme, ...globex, ...unscoped];
      const counts = { total: 6, denied: 2, byPermission: { 'doc:read': { allowed: 3, denied: 2 }, 'doc:write': { allowed: 1, denied: 0 } } };
      await withAcmeScope(async () => {
        expect(await reader.list({ ...day, limit: 10, allScopes: true })).to.deep.equal(all);
        expect(await reader.summary({ ...day, allScopes: true })).to.deep.equal(counts);
        expect(await reader.list({ ...day, limit: 10 })).to.deep.equal(all);
        expect(await reader.summary(day)).to.deep.equal(counts);
      });
    });
  });
});
