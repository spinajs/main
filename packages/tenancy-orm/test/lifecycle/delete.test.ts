import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { ConcurrencyConflict, InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';
import { Orm } from '@spinajs/orm';
import { TenantDataPart, TenantExportStore, TenantUnavailable, admitTenant, currentTenant, runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import type { TenantDataPartContext } from '@spinajs/tenancy';

import { DefaultTenantLifecycle, TENANTS_TABLE, TenantDeletionStopped, TenantLifecycle, TenantLifecycleEvents, TenantStateService } from '../../src/index.js';
import type { LifecycleOperationKind, LifecycleSteps, TenantLifecycleState, TenantModel } from '../../src/index.js';
import type { LifecycleLease } from '../../src/lifecycle/lease.js';
import { requireRow, tenancyDriver } from '../../src/lifecycle/record.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootRowApp, seedLifecycle } from './support/app.js';
import { RecordedEvents } from './support/events.js';
import { MemoryTenantExportStore } from './support/export-store.js';
import { LcCustomer, LcOrder, LcOrderLine } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class Flaky extends TenantDataPart {
  public static failures = 0;
  public static readonly seen: Array<{ tenant: string | undefined; keep: TenantDataPartContext['keep'] }> = [];
  public readonly name = 'flaky';
  public readonly order = 1;
  public readonly module = 'test:flaky';

  public purge(context: TenantDataPartContext): Promise<void> {
    Flaky.seen.push({ tenant: currentTenant()?.id, keep: context.keep });
    if (Flaky.failures === 0) return Promise.resolve();
    Flaky.failures -= 1;
    return Promise.reject(new Error('the part failed'));
  }
}

async function fill(tenant: string): Promise<void> {
  await runInTenant(tenant, async () => {
    await LcCustomer.insert({ name: `${tenant} customer`, country_id: null });
    const [customer] = await LcCustomer.all();
    await LcOrder.insert({ customer_id: customer.Id, code: `${tenant}-1` });
    const [order] = await LcOrder.all();
    await LcOrderLine.insert([{ order_id: order.Id, sku: 'a' }, { order_id: order.Id, sku: 'b' }]);
  });
}

const counts = (tenant: string): Promise<number[]> => runInTenant(tenant, async () => [(await LcCustomer.all()).length, (await LcOrder.all()).length, (await LcOrderLine.all()).length]);

describe('deleting a tenant', function () {
  this.timeout(60_000);
  let app: TestApp;
  let lifecycle: TenantLifecycle;

  before(async () => {
    app = await bootRowApp({}, (c) => {
      c.register(RecordedEvents).as(TenantLifecycleEvents);
      c.register(Flaky).as(TenantDataPart);
      c.register(MemoryTenantExportStore).as(TenantExportStore);
    });
    lifecycle = await app.resolve(TenantLifecycle);
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    await runAcrossTenants('test cleanup', async () => {
      for (const model of [LcOrderLine, LcOrder, LcCustomer]) await model.destroy().where(true).acrossTenants('test cleanup');
    });
    RecordedEvents.clear();
    MemoryTenantExportStore.clear();
    Flaky.failures = 0;
    Flaky.seen.length = 0;
  });

  it('removes the rows of the tenant, children first, clears its row and keeps every other tenant', async () => {
    await seedTenant({ id: 'acme', state: 'suspended', domains: ['acme.example'], settings: { 'intl.defaultLocale': 'pl' } });
    await seedTenant({ id: 'globex' });
    await fill('acme');
    await fill('globex');

    await lifecycle.delete('acme', { reason: 'contract ended' });

    expect(await counts('acme')).to.deep.eq([0, 0, 0]);
    expect(await counts('globex')).to.deep.eq([1, 1, 2]);
    const row = await requireRow('acme');
    expect([row.state, row.domains.filter((d) => d !== ''), row.settings]).to.deep.eq(['deleted', [], {}]);
    expect(row.lifecycleRecord().operation).to.eq(undefined);
    // Its step, before the rows of rows:verify and of parts:verify, then the sweep of parts:verify: a part without a
    // sweep of its own is purged there once more.
    expect(Flaky.seen).to.deep.eq([
      { tenant: 'acme', keep: [] },
      { tenant: 'acme', keep: [] },
      { tenant: 'acme', keep: [] },
      { tenant: 'acme', keep: [] },
    ]);
    expect(RecordedEvents.events.map((e) => [e.action, e.outcome, e.reason])).to.deep.eq([
      ['tenant.delete', 'attempt', 'contract ended'],
      ['tenant.delete', 'ok', 'contract ended'],
    ]);
    expect(RecordedEvents.events[0].data).to.deep.eq({ keepExport: false, notes: ['LcAuditNote points at the tenant model LcOrder (LcAuditNote.Order); its rows outlive the tenant'] });
    await lifecycle.delete('acme', { reason: 'again' });
    expect(RecordedEvents.events).to.have.length(2);
  });

  it('refuses an active tenant and a deletion without a reason', async () => {
    await seedTenant({ id: 'acme' });
    await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(InvalidOperation, 'tenant "acme" is active; suspend it first, a deletion cannot be undone');
    await expect(lifecycle.delete('acme', { reason: ' ' })).to.be.rejectedWith(InvalidArgument, 'delete needs a reason');
    expect(RecordedEvents.events).to.deep.eq([]);
  });

  it('refuses a tenant resumed between the first read and the claim, and writes nothing on its row (RC-7)', async () => {
    class ResumedMeanwhile extends DefaultTenantLifecycle {
      protected override async leased<T>(id: string, fn: (lease: LifecycleLease) => Promise<T>): Promise<T> {
        await this.resume(id);
        return super.leased(id, fn);
      }
    }
    await seedTenant({ id: 'acme' });
    await lifecycle.suspend('acme', 'unpaid');

    await expect(new ResumedMeanwhile().delete('acme', { reason: 'x' })).to.be.rejectedWith(InvalidOperation, 'tenant "acme" is active; suspend it first');
    const row = await requireRow('acme');
    expect(row.state).to.eq('active');
    expect(row.lifecycleRecord().operation).to.eq(undefined);
    await lifecycle.suspend('acme', 'unpaid');
    await lifecycle.resume('acme');
    expect((await requireRow('acme')).state).to.eq('active');
  });

  it('leaves the tenant deleting and refused when a step fails, and resumes there', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await fill('acme');
    Flaky.failures = 1;

    await expect(lifecycle.delete('acme', { reason: 'contract ended' })).to.be.rejectedWith(Error, 'the part failed');
    const half = await requireRow('acme');
    expect(half.state).to.eq('deleting');
    expect(half.lifecycleRecord().operation).to.deep.include({ kind: 'delete', done: ['deleting'], reason: 'contract ended' });
    expect(half.lifecycleRecord().operation?.failed).to.include({ step: 'part:flaky' });
    await expect(admitTenant('acme')).to.be.rejectedWith(TenantUnavailable, 'tenant "acme" is deleting');
    expect(RecordedEvents.events.map((e) => e.outcome)).to.deep.eq(['attempt', 'failed']);

    await lifecycle.delete('acme', { reason: 'contract ended' });
    expect((await requireRow('acme')).state).to.eq('deleted');
    expect(await counts('acme')).to.deep.eq([0, 0, 0]);
  });

  it('removes nothing when the audit trail refuses the attempt', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await fill('acme');
    RecordedEvents.refusals = 1;

    await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(Error, 'the audit trail refused the event');
    expect((await requireRow('acme')).state).to.eq('suspended');
    expect(await counts('acme')).to.deep.eq([1, 1, 2]);
  });

  it('takes over a provisioning that failed for good (P6), and hands the parts the exports it keeps', async () => {
    await seedTenant({ id: 'fresh', state: 'provisioning' });
    await seedLifecycle('fresh', { operation: { kind: 'provision', done: ['record'], startedAt: '2026-12-01T00:00:00.000Z' } });
    await lifecycle.delete('fresh', { reason: 'never finished' });
    expect((await requireRow('fresh')).state).to.eq('deleted');

    await seedTenant({ id: 'acme', state: 'suspended' });
    await lifecycle.export('acme', { fs: 'exports', path: 'acme-final' });
    await lifecycle.delete('acme', { reason: 'x', keepExport: true });
    expect(Flaky.seen.at(-1)).to.deep.eq({ tenant: 'acme', keep: [{ fs: 'exports', path: 'acme-final' }] });
  });

  it('records the other lifecycle operations', async () => {
    await seedTenant({ id: 'acme' });
    await lifecycle.suspend('acme', 'unpaid');
    await lifecycle.resume('acme');
    expect(RecordedEvents.events.map((e) => [e.action, e.outcome, e.reason ?? null])).to.deep.eq([
      ['tenant.suspend', 'ok', 'unpaid'],
      ['tenant.resume', 'ok', null],
    ]);
  });

  it('records the bridges of its process on the tenant, and refuses an export or a deletion where one is missing (BET7-H-R2)', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await fill('acme');
    await lifecycle.export('acme', { fs: 'exports', path: 'acme-1' });
    expect((await requireRow('acme')).lifecycleRecord().bridges).to.deep.eq(['test:flaky']);

    // What a CLI process meets: the application served the tenant with a bridge this process did not import.
    await seedLifecycle('acme', { ...(await requireRow('acme')).lifecycleRecord(), bridges: ['@spinajs/tenancy-orm/teams', 'test:flaky'] });
    await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(InvalidOperation, 'tenant "acme" was served with @spinajs/tenancy-orm/teams, which this process did not import');
    await expect(lifecycle.export('acme', { fs: 'exports', path: 'acme-2' })).to.be.rejectedWith(InvalidOperation, 'which this process did not import');
    expect((await requireRow('acme')).state).to.eq('suspended');
    expect(await counts('acme')).to.deep.eq([1, 1, 2]);
    expect(RecordedEvents.events.filter((e) => e.action === 'tenant.delete')).to.deep.eq([]);
    expect(Flaky.seen).to.deep.eq([]);
  });

  it('stops at rows:verify while rows keep coming, keeps the tenant deleting and records where it stopped', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await runInTenant('acme', () => LcCustomer.insert({ name: 'acme customer', country_id: null }));
    const driver = (await app.resolve(Orm)).Connections.get('lc');
    if (driver === undefined) throw new Error('no connection lc');
    // A writer that never ends: every deleted customer of acme comes back as a new one.
    await driver.schema().raw(`CREATE TRIGGER lc_again AFTER DELETE ON lc_customer WHEN OLD.tenant_id = 'acme' BEGIN INSERT INTO lc_customer (tenant_id, name) VALUES ('acme', 'again'); END`);
    let stopped: unknown;
    try {
      stopped = await lifecycle.delete('acme', { reason: 'x' }).then(
        () => undefined,
        (err: unknown) => err,
      );
    } finally {
      await driver.schema().raw('DROP TRIGGER lc_again');
    }
    expect(stopped).to.be.instanceOf(TenantDeletionStopped).and.include({ step: 'rows:verify' });
    expect((await requireRow('acme')).state).to.eq('deleting');
    const failed = RecordedEvents.events.find((e) => e.action === 'tenant.delete' && e.outcome === 'failed');
    expect(failed?.data).to.deep.include({ stopped: { step: 'rows:verify', objects: ['LcCustomer (1)'] } });
  });

  it('records the bridges of its process on a tenant it provisions (BET7-H-R2)', async () => {
    await lifecycle.provision({ id: 'beta', slug: 'beta', name: 'Beta' });
    expect((await requireRow('beta')).lifecycleRecord().bridges).to.deep.eq(['test:flaky']);
  });

  it('stops at schema in a process that cannot reach the tenant schema, instead of ending deleted with it left', async () => {
    await seedTenant({ id: 'acme', state: 'suspended', placement: { kind: 'schema', schema: 't_acme' } });
    await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(InvalidOperation, 'this process has no schema-mode model');
    expect((await requireRow('acme')).state).to.eq('deleting');
  });

  it('deletes again what was written after a model had its step, before the tenant is deleted (READ-H-12)', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await seedTenant({ id: 'globex' });
    await fill('acme');
    await fill('globex');
    const driver = (await app.resolve(Orm)).Connections.get('lc');
    if (driver === undefined) throw new Error('no connection lc');
    // A writer that is still running: an order line of acme appears after the step of LcOrderLine ran.
    await driver.schema().raw(`CREATE TRIGGER lc_late AFTER DELETE ON lc_customer WHEN OLD.tenant_id = 'acme' BEGIN INSERT INTO lc_order_line (tenant_id, order_id, sku) VALUES ('acme', 0, 'late'); END`);
    try {
      await lifecycle.delete('acme', { reason: 'contract ended' });
    } finally {
      await driver.schema().raw('DROP TRIGGER lc_late');
    }
    expect((await requireRow('acme')).state).to.eq('deleted');
    expect(await counts('acme')).to.deep.eq([0, 0, 0]);
    expect(await counts('globex')).to.deep.eq([1, 1, 2]);
  });
});

/** Arms a move to active that commits after delete() read the row under the lease (admit) and before its first record write. */
class ActivatedAfterAdmit extends DefaultTenantLifecycle {
  public static activation: (() => Promise<unknown>) | undefined;
  public static armed = false;

  protected override operate<T>(id: string, kind: LifecycleOperationKind, reason: string | undefined, body: (steps: LifecycleSteps) => Promise<T>, admit?: (row: TenantModel) => void | Promise<void>): Promise<T> {
    return super.operate(id, kind, reason, body, async (row) => {
      await admit?.(row);
      if (kind === 'delete') ActivatedAfterAdmit.armed = true;
    });
  }
}

const ABANDONED: TenantLifecycleState = { operation: { kind: 'provision', done: [], startedAt: '2026-11-30T00:00:00.000Z', failed: { step: 'seed:x', message: 'boom', at: '2026-11-30T00:01:00.000Z' } } };
const STILL_ACTIVE = 'tenant "acme" is active; suspend it first';

describe('a deletion overtaken by a move to active after it read the row under the lease', function () {
  this.timeout(30_000);
  let app: TestApp;
  let lifecycle: ActivatedAfterAdmit;

  before(async () => {
    app = await bootRowApp();
    lifecycle = new ActivatedAfterAdmit();
    const driver = await tenancyDriver();
    const execute = driver.execute.bind(driver);
    // The next statement after admit is the deletion's first record write; the activation commits just before it.
    driver.execute = async (builder): Promise<unknown> => {
      const activation = ActivatedAfterAdmit.armed ? ActivatedAfterAdmit.activation : undefined;
      if (activation !== undefined) {
        ActivatedAfterAdmit.armed = false;
        ActivatedAfterAdmit.activation = undefined;
        await activation();
      }
      return execute(builder);
    };
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    ActivatedAfterAdmit.armed = false;
  });

  it('refuses when a resume committed first, leaves no deletion on the active tenant, and deletes it after a suspension', async () => {
    await seedTenant({ id: 'acme' });
    await lifecycle.suspend('acme', 'unpaid');
    ActivatedAfterAdmit.activation = () => lifecycle.resume('acme');

    await expect(lifecycle.delete('acme', { reason: 'contract ended' })).to.be.rejectedWith(InvalidOperation, STILL_ACTIVE);
    const row = await requireRow('acme');
    expect([row.state, row.lifecycleRecord().operation]).to.deep.eq(['active', undefined]);

    await lifecycle.suspend('acme', 'unpaid');
    await lifecycle.delete('acme', { reason: 'contract ended' });
    expect((await requireRow('acme')).state).to.eq('deleted');
  });

  it('refuses when a move of an abandoned provisioning to active committed first, and deletes it after a suspension', async () => {
    await seedTenant({ id: 'acme', state: 'provisioning' });
    await seedLifecycle('acme', ABANDONED);
    const states = await DI.resolve(TenantStateService);
    ActivatedAfterAdmit.activation = () => states.transition('acme', 'active');

    await expect(lifecycle.delete('acme', { reason: 'contract ended' })).to.be.rejectedWith(InvalidOperation, STILL_ACTIVE);
    const row = await requireRow('acme');
    expect([row.state, row.lifecycleRecord().operation?.kind]).to.deep.eq(['active', 'provision']);

    await lifecycle.suspend('acme', 'unpaid');
    await lifecycle.delete('acme', { reason: 'contract ended' });
    expect((await requireRow('acme')).state).to.eq('deleted');
  });

  it('refuses with the takeover conflict when another process took the lease before the first write, and moves nothing', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    ActivatedAfterAdmit.activation = async () => (await tenancyDriver()).update().in(TENANTS_TABLE).update({ lifecycle_owner: 'another-process' }).where('id', 'acme');

    await expect(lifecycle.delete('acme', { reason: 'contract ended' })).to.be.rejectedWith(ConcurrencyConflict, 'tenant "acme" was taken over by another lifecycle operation');
    const row = await requireRow('acme');
    expect([row.state, row.lifecycleRecord().operation]).to.deep.eq(['suspended', undefined]);
  });

  it('names the move when the tenant was moved to another state by hand, and finishes when run again', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    const states = await DI.resolve(TenantStateService);
    ActivatedAfterAdmit.activation = () => states.transition('acme', 'deleting');

    await expect(lifecycle.delete('acme', { reason: 'contract ended' })).to.be.rejectedWith(ConcurrencyConflict, 'tenant "acme" moved from suspended to deleting while its deletion started; run the deletion again');
    expect((await requireRow('acme')).lifecycleRecord().operation).to.eq(undefined);

    await lifecycle.delete('acme', { reason: 'contract ended' });
    expect((await requireRow('acme')).state).to.eq('deleted');
  });
});
