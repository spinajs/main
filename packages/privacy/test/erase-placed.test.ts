import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import { Orm, QueryContext, QueryMiddleware, SelectQueryBuilder, UpdateQueryBuilder } from '@spinajs/orm';
import type { OrmDriver, QueryBuilder } from '@spinajs/orm';
import { TenancyServices, currentTenant, runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import type { TenantState } from '@spinajs/tenancy';
import { tenantRouter } from '@spinajs/tenancy-orm';

import { ErasureFailed, PrivacyConfigError, PrivacyListener, privacy } from '../src/index.js';
import type { EraseOptions, ErasureReport, PrivacyEvent } from '../src/index.js';
import { PvAddress, PvCampaign, PvCoupon, PvInvoice, PvNewsletter, PvOrder, PvOrderWithCoupon, PvPick, PvShipment, PvVisitNote } from './models/placed.js';
import { bootPv } from './support/placed.js';
import type { PvApp } from './support/placed.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

interface Told {
  readonly tenant: string | undefined;
  readonly report: ErasureReport;
  readonly subjectErased: boolean;
}

const told: Told[] = [];
let failGlobalOnce = false;
let failTenantOnce: string | undefined;
let failUpdateIn: string | undefined;
let failGlobalRead = false;
let writesOnSqlite = false;

class Recording extends PrivacyListener {
  public readonly required = true;

  public override writesOn(): Iterable<OrmDriver> {
    const sqlite = DI.get(Orm)?.Connections.get('sqlite');
    return writesOnSqlite && sqlite ? [sqlite] : [];
  }

  public on(event: PrivacyEvent): Promise<void> {
    if (event.type !== 'erased') return Promise.resolve();
    const tenant = currentTenant()?.id;
    told.push({ tenant, report: event.report, subjectErased: event.subjectErased });
    if (failGlobalOnce && tenant === undefined) {
      failGlobalOnce = false;
      return Promise.reject(new Error('audit store down'));
    }
    if (tenant !== undefined && tenant === failTenantOnce) {
      failTenantOnce = undefined;
      return Promise.reject(new Error('tenant audit store down'));
    }
    return Promise.resolve();
  }
}

/** A lost connection inside one tenant: the update of its orders fails; or the global read after the tenant parts. */
class FailsOrdersIn extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (failUpdateIn !== undefined && query instanceof UpdateQueryBuilder && query.Model === PvOrder && currentTenant()?.id === failUpdateIn) throw new Error('connection lost');
    if (failGlobalRead && told.length > 0 && query instanceof SelectQueryBuilder && query.Model === PvNewsletter && currentTenant() === undefined) throw new Error('replica down');
  }
}

// Device and Phonebook (shop.ts) are personal models no relation reaches.
const erase42 = (options: EraseOptions = {}): Promise<ErasureReport> => runAcrossTenants('erasure request 17', () => privacy().erase({ type: 'pv_users', id: 42 }, { allowUnreachable: true, ...options }));
const VISITED = ['acme', 'globex', 'initech'];
const counts = (report: ErasureReport) => report.steps.map((s) => [s.model, s.action, s.rows]);

async function addressOf(pv: PvApp, tenant: string, id = 1): Promise<unknown> {
  return (await pv.rows('pv_orders', tenant)).find((o) => o.Id === id)?.DeliveryAddress;
}

describe('erase across tenants under schema isolation', function () {
  this.timeout(60_000);
  let pv: PvApp;

  beforeEach(async () => {
    told.length = 0;
    failGlobalOnce = false;
    failTenantOnce = undefined;
    failUpdateIn = undefined;
    failGlobalRead = false;
    writesOnSqlite = false;
    pv = await bootPv({
      register: (c) => {
        c.register(Recording).as(PrivacyListener);
        c.register(FailsOrdersIn).as(QueryMiddleware);
      },
    });
  });
  afterEach(() => pv?.dispose());

  it('blanks order 1, its note and the visit in every visited tenant, then erases the global rows', async () => {
    const report = await erase42();
    for (const tenant of VISITED) {
      expect(await addressOf(pv, tenant), tenant).to.eq(null);
      expect((await pv.rows('pv_notes', tenant)).map((n) => n.Text)).to.deep.eq([null]);
      expect((await pv.rows('pv_picks', tenant)).map((p) => p.NewsletterId)).to.deep.eq([null]);
    }
    expect(await addressOf(pv, 'acme', 2)).to.eq('acme street 2');
    expect((await pv.rows('pv_visits')).map((v) => [v.tenant_id, v.Ip])).to.deep.eq([
      ['acme', null],
      ['globex', null],
      ['initech', null],
      ['hooli', '10.0.0.4'],
    ]);
    expect(await pv.rows('pv_newsletters')).to.deep.eq([]);
    expect((await pv.rows('pv_users')).map((u) => u.Email)).to.deep.eq(['bob@example.com', 'erased:pv_users:42']);

    expect(Object.keys(report.tenants ?? {}).sort()).to.deep.eq(VISITED);
    for (const tenant of VISITED) {
      const part = report.tenants?.[tenant];
      expect(part?.scope).to.deep.eq({ tenant, acrossTenants: false });
      expect(part?.steps.filter((s) => s.action !== 'shared').every((s) => s.committed)).to.eq(true);
      expect(counts(part!)).to.deep.eq([
        ['PvPick', 'nullify', 1],
        ['PvVisit', 'blank', 1],
        ['PvNote', 'blank', 1],
        ['PvOrder', 'blank', 1],
      ]);
    }
    expect(report.scope).to.deep.eq({ acrossTenants: true });
    expect(report.steps.map((s) => [s.model, s.action, s.rows, s.committed])).to.deep.eq([
      ['PvNewsletter', 'delete', 1, true],
      ['PvUser', 'blank', 1, true],
    ]);
  });

  it('tells the listeners inside each tenant, then the global part without the tenant parts, last', async () => {
    await erase42();
    expect(told.slice(0, 3).map((t) => t.tenant).sort()).to.deep.eq(VISITED);
    expect(told.slice(0, 3).every((t) => t.report.tenants === undefined)).to.eq(true);
    expect(told.map((t) => t.tenant)[3]).to.eq(undefined);
    expect(told).to.have.length(4);
    expect(told[3].report.tenants).to.eq(undefined);
    expect(told[3].report.notVisited).to.eq(undefined);
    expect(told[3].report.steps.map((s) => s.model)).to.deep.eq(['PvNewsletter', 'PvUser']);
  });

  it('goes on after a failing tenant, skips the global part, and a rerun erases the rest', async () => {
    failUpdateIn = 'globex';
    const err: unknown = await erase42().catch((e: unknown) => e);
    expect(err).to.be.instanceOf(ErasureFailed);
    const failed = err as ErasureFailed;
    expect(failed.message).to.match(/globex/);
    expect(failed.report.steps).to.deep.eq([]);
    expect(failed.report.tenants?.globex.steps.some((s) => s.committed)).to.eq(false);
    expect(await addressOf(pv, 'acme')).to.eq(null);
    expect(await addressOf(pv, 'initech')).to.eq(null);
    expect(await addressOf(pv, 'globex')).to.eq('globex street 1');
    expect((await pv.rows('pv_users')).map((u) => u.Email)).to.deep.eq(['bob@example.com', 'ann@example.com']);
    expect(await pv.rows('pv_newsletters')).to.have.length(1);

    told.length = 0;
    await expect(runAcrossTenants('replay', () => privacy().forgetAudit(failed.report))).to.be.rejectedWith(PrivacyConfigError, /pv_users:42 did not commit, so the subject's rows still exist/);
    expect(told).to.deep.eq([]);

    failUpdateIn = undefined;
    await erase42();
    expect(await addressOf(pv, 'globex')).to.eq(null);
    expect((await pv.rows('pv_users')).map((u) => u.Email)).to.deep.eq(['bob@example.com', 'erased:pv_users:42']);
    expect(await pv.rows('pv_newsletters')).to.deep.eq([]);
  });

  it('tells a tenant part subjectErased false; only the global part tells true', async () => {
    failUpdateIn = 'globex';
    await erase42().catch((e: unknown) => e);
    expect((await pv.rows('pv_users')).map((u) => u.Email)).to.deep.eq(['bob@example.com', 'ann@example.com']);
    expect(told.map((t) => [t.tenant, t.subjectErased]).sort()).to.deep.eq([['acme', false], ['initech', false]]);
    told.length = 0;
    failUpdateIn = undefined;
    await erase42();
    expect(told.map((t) => [t.tenant ?? 'global', t.subjectErased]).sort()).to.deep.eq([['acme', false], ['global', true], ['globex', false], ['initech', false]]);
  });

  it('refuses inside one tenant and outside any tenant scope, before any write', async () => {
    const call = () => privacy().erase({ type: 'pv_users', id: 42 }, { allowUnreachable: true });
    await expect(runInTenant('acme', call)).to.be.rejectedWith(PrivacyConfigError, /pv_users:42 has rows in tenant models \(.*PvOrder.*\); erase it across tenants/);
    await expect(call()).to.be.rejectedWith(PrivacyConfigError, /pv_users:42 has rows in tenant models \(.*PvOrder.*\); erase it across tenants: runAcrossTenants\(reason\)/);
    expect(await addressOf(pv, 'acme')).to.eq('acme street 1');
    expect((await pv.rows('pv_users')).map((u) => u.Email)).to.deep.eq(['bob@example.com', 'ann@example.com']);
  });

  it('reports in a dry run the counts the real run writes, and writes and tells nothing', async () => {
    const dry = await erase42({ dryRun: true });
    expect(await addressOf(pv, 'acme')).to.eq('acme street 1');
    expect(await pv.rows('pv_newsletters')).to.have.length(1);
    expect(told).to.deep.eq([]);
    await expect(runAcrossTenants('replay', () => privacy().forgetAudit(dry))).to.be.rejectedWith(PrivacyConfigError, /pv_users:42 is a dry run/);
    expect(told).to.deep.eq([]);
    const real = await erase42();
    expect(dry.dryRun).to.eq(true);
    expect(Object.keys(dry.tenants ?? {}).sort()).to.deep.eq(VISITED);
    for (const tenant of VISITED) expect(counts(dry.tenants![tenant])).to.deep.eq(counts(real.tenants![tenant]));
    expect(counts(dry)).to.deep.eq(counts(real));
  });

  it('replays a report whose global listener failed: each tenant part inside its tenant, then the global part', async () => {
    failGlobalOnce = true;
    const err: unknown = await erase42().catch((e: unknown) => e);
    expect(err).to.be.instanceOf(ErasureFailed);
    const report = (err as ErasureFailed).report;
    expect(Object.keys(report.tenants ?? {}).sort()).to.deep.eq(VISITED);
    expect(report.steps.every((s) => s.committed)).to.eq(true);

    told.length = 0;
    await runAcrossTenants('replay', () => privacy().forgetAudit(report));
    expect(told.slice(0, 3).map((t) => t.tenant).sort()).to.deep.eq(VISITED);
    expect(told.map((t) => t.tenant)[3]).to.eq(undefined);
    expect(told[3].report.tenants).to.eq(undefined);
    await expect(privacy().forgetAudit(report)).to.be.rejectedWith(PrivacyConfigError, /was made across tenants/);

    told.length = 0;
    const globex = report.tenants!.globex;
    const uncommitted = { ...report, tenants: { ...report.tenants, globex: { ...globex, steps: globex.steps.map((s) => ({ ...s, committed: false })) } } };
    await runAcrossTenants('replay', () => privacy().forgetAudit(uncommitted));
    expect(told.map((t) => t.tenant)).to.have.members(['acme', 'initech', undefined]);
  });

  it('keeps a tenant listener failure in ErasureFailed.audit and skips the global part', async () => {
    failTenantOnce = 'acme';
    const err: unknown = await erase42().catch((e: unknown) => e);
    expect(err).to.be.instanceOf(ErasureFailed);
    expect((err as ErasureFailed).audit).to.have.length(1);
    expect((err as ErasureFailed).report.steps).to.deep.eq([]);
    expect(await pv.rows('pv_newsletters')).to.have.length(1);
  });

  it('refuses a report whose global part committed without the subject step, before any tenant part is told', async () => {
    failGlobalOnce = true;
    const { report } = (await erase42().catch((e: unknown) => e)) as ErasureFailed;
    const withoutSubject = { ...report, steps: report.steps.map((s) => (s.model === 'PvUser' ? { ...s, committed: false } : s)) };
    expect(withoutSubject.steps.some((s) => s.committed)).to.eq(true);
    told.length = 0;
    await expect(runAcrossTenants('replay', () => privacy().forgetAudit(withoutSubject))).to.be.rejectedWith(PrivacyConfigError, /pv_users:42 did not commit, so the subject's rows still exist/);
    expect(told).to.deep.eq([]);
  });

  it('visits active and suspended tenants only, and names the provisioning and deleting ones as not visited', async () => {
    const report = await erase42();
    expect([...(report.notVisited ?? [])].sort((a, b) => a.tenant.localeCompare(b.tenant))).to.deep.eq([
      { tenant: 'hooli', state: 'deleting' },
      { tenant: 'stark', state: 'provisioning' },
    ]);
    expect(Object.keys(report.tenants ?? {})).to.not.include.members(['hooli', 'umbrella', 'stark']);
    expect((await pv.rows('pv_visits')).find((v) => v.tenant_id === 'hooli')?.Ip).to.eq('10.0.0.4');
  });

  it("refuses inside the caller's transaction on the base connection before any tenant is written", async () => {
    await pv.base.transaction(async () => {
      await expect(erase42()).to.be.rejectedWith(PrivacyConfigError, /call it outside the transaction open on connection pv/);
      await expect(erase42({ dryRun: true })).to.be.rejectedWith(PrivacyConfigError, /call it outside the transaction open on connection pv/);
    });
    expect(await addressOf(pv, 'acme')).to.eq('acme street 1');
    expect(told).to.deep.eq([]);
  });

  it("refuses inside the caller's transaction on a connection a listener writes before any tenant is written; a dry run passes", async () => {
    writesOnSqlite = true;
    const sqlite = DI.get(Orm)?.Connections.get('sqlite');
    if (!sqlite) throw new Error('no sqlite connection');
    await sqlite.transaction(async () => {
      await expect(erase42()).to.be.rejectedWith(PrivacyConfigError, /call it outside the transaction open on connection sqlite/);
      expect((await erase42({ dryRun: true })).dryRun).to.eq(true);
    });
    expect(await addressOf(pv, 'acme')).to.eq('acme street 1');
    expect(told).to.deep.eq([]);
  });

  it('fails when a tenant leaves the visited states during the pass, and skips the global part', async () => {
    const { registry } = await DI.RootContainer.resolve(TenancyServices);
    const list = registry.list.bind(registry);
    let calls = 0;
    registry.list = (filter?: { states?: TenantState[] }) => {
      const n = ++calls;
      return (async function* () {
        // The second listing is forEachTenant's: globex starts deleting before its page is read.
        if (n === 2) await pv.base.executeOnDb(`UPDATE tenants SET state = 'deleting' WHERE id = 'globex'`, [], QueryContext.Schema);
        yield* list(filter);
      })();
    };
    const err: unknown = await erase42().catch((e: unknown) => e);
    expect(err).to.be.instanceOf(ErasureFailed);
    expect((err as ErasureFailed).message).to.match(/globex .*changed state \(active -> deleting\)/);
    expect(await addressOf(pv, 'globex')).to.eq('globex street 1');
    expect((await pv.rows('pv_users')).map((u) => u.Email)).to.deep.eq(['bob@example.com', 'ann@example.com']);
  });

  it('keeps the committed tenant parts when the global part fails before its first write', async () => {
    failGlobalRead = true;
    const err: unknown = await erase42().catch((e: unknown) => e);
    expect(err).to.be.instanceOf(ErasureFailed);
    const report = (err as ErasureFailed).report;
    expect(report.error).to.match(/replica down/);
    expect(report.steps).to.deep.eq([]);
    expect(Object.keys(report.tenants ?? {}).sort()).to.deep.eq(VISITED);
    expect(await addressOf(pv, 'acme')).to.eq(null);
    expect(await pv.rows('pv_newsletters')).to.have.length(1);
  });
});

describe('erase across tenants: model shapes the per-tenant route refuses', function () {
  this.timeout(60_000);
  let pv: PvApp | undefined;

  afterEach(() => pv?.dispose());

  const refused = async (pattern: RegExp): Promise<void> => {
    await expect(erase42()).to.be.rejectedWith(PrivacyConfigError, pattern);
    expect(await addressOf(pv!, 'acme')).to.eq('acme street 1');
    expect((await pv!.rows('pv_users')).map((u) => u.Email)).to.deep.eq(['bob@example.com', 'ann@example.com']);
  };

  it('refuses a global model reached through a tenant row (R1)', async () => {
    pv = await bootPv({ extra: [PvInvoice] });
    await refused(/PvInvoice\.OrderId of the global model PvInvoice names rows of the tenant model PvOrder/);
  });

  it('refuses a global model reached through a row-mode tenant row (R1)', async () => {
    pv = await bootPv({ extra: [PvVisitNote] });
    await refused(/PvVisitNote\.VisitId of the global model PvVisitNote names rows of the tenant model PvVisit/);
  });

  it('refuses a key of a global model into a tenant outward model that no path uses (R1)', async () => {
    pv = await bootPv({ extra: [PvCoupon, PvOrderWithCoupon, PvCampaign] });
    await refused(/PvCampaign\.CouponId of the global model PvCampaign names rows of the tenant model PvCoupon/);
  });

  it('refuses a global outward model that tenant rows reference (R2)', async () => {
    pv = await bootPv({ extra: [PvAddress, PvShipment] });
    await refused(/PvAddress is a global model that rows of the tenant models PvShipment reference/);
  });
});

describe('erase across tenants: a tenant part refused inside its tenant', function () {
  this.timeout(60_000);
  let pv: PvApp | undefined;
  afterEach(() => pv?.dispose());

  it('refuses a NOT NULL placed column found inside each tenant before its first write, and skips the global part', async () => {
    // Without a read before the plan, PvPick's nullability is unknown too and blocks the plan before the route.
    pv = await bootPv({ columnsAtBoot: false, without: [PvPick], ddl: { pv_orders: '"Id" int PRIMARY KEY, "UserId" int NOT NULL, "DeliveryAddress" text NOT NULL' } });
    // With no active tenant ready() reads nothing: the columns are first read inside each (suspended) tenant.
    await pv.base.executeOnDb(`UPDATE tenants SET state = 'suspended' WHERE state = 'active'`, [], QueryContext.Schema);
    const err: unknown = await erase42().catch((e: unknown) => e);
    expect(err).to.be.instanceOf(ErasureFailed);
    const report = (err as ErasureFailed).report;
    for (const tenant of VISITED) {
      expect(report.tenants?.[tenant]?.steps).to.deep.eq([]);
      expect(report.tenants?.[tenant]?.scope).to.deep.eq({ tenant, acrossTenants: false });
      expect(report.tenants?.[tenant]?.error).to.match(/PvOrder\.DeliveryAddress: the column is NOT NULL/);
      expect((await pv.rows('pv_notes', tenant)).map((n) => n.Text)).to.deep.eq([`${tenant} note`]);
    }
    expect((await pv.rows('pv_visits')).every((v) => v.Ip !== null)).to.eq(true);
    expect(await pv.rows('pv_newsletters')).to.have.length(1);
    expect((await pv.rows('pv_users')).map((u) => u.Email)).to.deep.eq(['bob@example.com', 'ann@example.com']);
  });
});

describe('erase across tenants right after boot', function () {
  this.timeout(60_000);
  let pv: PvApp | undefined;
  afterEach(() => pv?.dispose());

  it('reads the placed columns before the plan, so the first call is not blocked by their unknown nullability', async () => {
    pv = await bootPv({ columnsAtBoot: false });
    await erase42();
    expect(await addressOf(pv, 'acme')).to.eq(null);
    expect((await pv.rows('pv_picks', 'acme')).map((p) => p.NewsletterId)).to.deep.eq([null]);
  });

  it('names the unread columns when no active tenant has a schema to read them from', async () => {
    pv = await bootPv({ columnsAtBoot: false });
    await pv.base.executeOnDb(`UPDATE tenants SET state = 'suspended' WHERE state = 'active'`, [], QueryContext.Schema);
    await expect(erase42()).to.be.rejectedWith(PrivacyConfigError, /PvPick\.NewsletterId \(unknown-nullability\).*The columns of PvPick were not read/);
    expect(await addressOf(pv, 'acme')).to.eq('acme street 1');
  });

  it('refuses a NOT NULL placed column before the route when an active tenant has the columns', async () => {
    pv = await bootPv({ columnsAtBoot: false, without: [PvPick], ddl: { pv_orders: '"Id" int PRIMARY KEY, "UserId" int NOT NULL, "DeliveryAddress" text NOT NULL' } });
    await expect(erase42()).to.be.rejectedWith(PrivacyConfigError, /PvOrder\.DeliveryAddress: the column is NOT NULL, so erasure needs an erasedValue/);
    expect(await addressOf(pv, 'acme')).to.eq('acme street 1');
    expect(await pv.rows('pv_newsletters')).to.have.length(1);
  });

  it('rejects with the error of a failed read, writes nothing, and reads again on the next call', async () => {
    pv = await bootPv({ columnsAtBoot: false });
    const router = tenantRouter()!;
    const read = router.readColumns.bind(router);
    let fail = true;
    router.readColumns = (orm, schema, force) => {
      if (!fail) return read(orm, schema, force);
      fail = false;
      return Promise.reject(new Error('read failed'));
    };
    await expect(erase42()).to.be.rejectedWith(/read failed/);
    expect(await addressOf(pv, 'acme')).to.eq('acme street 1');
    expect((await pv.rows('pv_users')).map((u) => u.Email)).to.deep.eq(['bob@example.com', 'ann@example.com']);
    await erase42();
    expect(await addressOf(pv, 'acme')).to.eq(null);
  });
});
