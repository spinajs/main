import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Log, MemoryTarget } from '@spinajs/log';
import { Orm } from '@spinajs/orm';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { TenantDataPart, TenantUnavailable, admitTenant, assertDeletingTenant, runAcrossTenants } from '@spinajs/tenancy';
import type { TenantDataPartContext } from '@spinajs/tenancy';

import { DefaultTenantLifecycle, TENANCY_LIFECYCLE_DEFAULTS, TenantDeletionStopped, TenantLifecycleEvents, lifecycleDrainMs } from '../../src/index.js';
import { drainOffWarning } from '../../src/lifecycle/delete.js';
import { requireRow } from '../../src/lifecycle/record.js';
import { SRC_MIGRATION_DIRS } from '../support/migrations.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootRowApp } from './support/app.js';
import { RecordedEvents } from './support/events.js';
import { LcCustomer, LcMemo } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const MINUTE = 60_000;

/** A control-plane store of rows by tenant, as the outbox, the sessions or the scheduler keep them. */
const ledger = new Map<string, number>();
const rowsOf = (tenant: string): number => ledger.get(tenant) ?? 0;

class LedgerPart extends TenantDataPart {
  /** A writer that does not end: it adds a row after every purge and every sweep. */
  public static keepWriting = false;
  public readonly name = 'ledger';
  public readonly order = 900;
  public readonly module = 'test:ledger';

  public purge(context: TenantDataPartContext): Promise<void> {
    assertDeletingTenant(context, 'the ledger rows');
    if (LedgerPart.keepWriting) ledger.set(context.tenant.id, 1);
    else ledger.delete(context.tenant.id);
    return Promise.resolve();
  }

  public override sweep(context: TenantDataPartContext): Promise<number> {
    assertDeletingTenant(context, 'the ledger rows');
    const removed = rowsOf(context.tenant.id);
    ledger.set(context.tenant.id, LedgerPart.keepWriting ? 1 : 0);
    return Promise.resolve(removed);
  }
}

/** A unit of work admitted before the suspension: it writes one ledger row of the tenant after the ledger's part ran. */
class Straggler extends TenantDataPart {
  public static pending = 1;
  public readonly name = 'straggler';
  public readonly order = 950;
  public readonly module = 'test:straggler';

  public purge(context: TenantDataPartContext): Promise<void> {
    if (Straggler.pending > 0) {
      Straggler.pending -= 1;
      ledger.set(context.tenant.id, rowsOf(context.tenant.id) + 1);
    }
    return Promise.resolve();
  }
}

/** A part that, as authz's does, reads the tenant's rows to forget what it keeps of them: it notes the names it saw. */
class RowReader extends TenantDataPart {
  public static seen: string[] = [];
  public readonly name = 'row-reader';
  public readonly order = 200;
  public readonly module = 'test:row-reader';

  public async purge(context: TenantDataPartContext): Promise<void> {
    assertDeletingTenant(context, 'what it keeps of the rows');
    RowReader.seen.push(...(await LcCustomer.where('tenant_id', context.tenant.id)).map((c) => c.name));
  }
}

/** The test's clock and drain. */
class Clocked extends DefaultTenantLifecycle {
  public clock = Date.parse('2026-12-01T10:00:00.000Z');
  public drain = 0;

  protected override now(): number {
    return this.clock;
  }

  protected override drainMs(): number {
    return this.drain;
  }
}

describe('the final pass of a deletion', function () {
  this.timeout(60_000);
  let app: TestApp;
  let lifecycle: Clocked;

  before(async () => {
    app = await bootRowApp({}, (c) => {
      c.register(RecordedEvents).as(TenantLifecycleEvents);
      c.register(LedgerPart).as(TenantDataPart);
      c.register(Straggler).as(TenantDataPart);
      c.register(RowReader).as(TenantDataPart);
    });
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    RecordedEvents.clear();
    ledger.clear();
    LedgerPart.keepWriting = false;
    Straggler.pending = 1;
    RowReader.seen = [];
    lifecycle = new Clocked();
  });

  const insertLateCustomer = async (): Promise<void> => {
    const driver = (await app.resolve(Orm)).Connections.get('lc');
    if (driver === undefined) throw new Error('no connection lc');
    await driver.schema().raw(`INSERT INTO lc_customer (tenant_id, name, country_id) VALUES ('acme', 'late', NULL)`);
  };

  it('removes what a writer added after its part ran, and reports deleted only after a clean sweep', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    ledger.set('acme', 3);
    ledger.set('globex', 2);

    await lifecycle.delete('acme', { reason: 'contract ended' });

    expect([rowsOf('acme'), rowsOf('globex')]).to.deep.eq([0, 2]);
    expect((await requireRow('acme')).state).to.eq('deleted');
    expect(RecordedEvents.events.map((e) => e.outcome)).to.deep.eq(['attempt', 'ok']);
  });

  it('stops at parts:verify while rows keep coming, never ending deleted, and finishes once the writer ended', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    LedgerPart.keepWriting = true;

    const stopped: unknown = await lifecycle.delete('acme', { reason: 'x' }).then(() => undefined, (err: unknown) => err);
    expect(stopped).to.be.instanceOf(TenantDeletionStopped).and.include({ tenant: 'acme', step: 'parts:verify' });
    const row = await requireRow('acme');
    expect(row.state).to.eq('deleting');
    expect(row.lifecycleRecord().operation?.failed).to.include({ step: 'parts:verify' });
    expect(RecordedEvents.events.map((e) => e.outcome)).to.deep.eq(['attempt', 'failed']);
    expect(RecordedEvents.events[1].data).to.deep.include({ stopped: { step: 'parts:verify', objects: ['ledger (1)'] } });
    await expect(admitTenant('acme')).to.be.rejectedWith(TenantUnavailable);

    LedgerPart.keepWriting = false;
    await lifecycle.delete('acme', { reason: 'x' });
    expect([(await requireRow('acme')).state, rowsOf('acme')]).to.deep.eq(['deleted', 0]);
  });

  it('checks the rows again when a deletion that stopped at parts:verify runs again', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    LedgerPart.keepWriting = true;
    await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(TenantDeletionStopped);
    const driver = (await app.resolve(Orm)).Connections.get('lc');
    if (driver === undefined) throw new Error('no connection lc');
    await driver.schema().raw(`INSERT INTO lc_customer (tenant_id, name, country_id) VALUES ('acme', 'late', NULL)`);
    await driver.schema().raw(`INSERT INTO lc_memo (tenant_id, text, DeletedAt) VALUES ('acme', 'late', '2026-12-01 10:00:00')`);
    LedgerPart.keepWriting = false;

    await lifecycle.delete('acme', { reason: 'x' });

    const left = await runAcrossTenants('test', async () => [
      (await LcCustomer.where('tenant_id', 'acme').acrossTenants('test')).length,
      (await LcMemo.where('tenant_id', 'acme').withDeleted().acrossTenants('test')).length,
    ]);
    expect([(await requireRow('acme')).state, left]).to.deep.eq(['deleted', [0, 0]]);
  });

  it('runs the final pass only once the drain has passed since the suspension', async () => {
    await seedTenant({ id: 'acme' });
    lifecycle.drain = 15 * MINUTE;
    await lifecycle.suspend('acme', 'contract ended');

    lifecycle.clock += MINUTE;
    const stopped: unknown = await lifecycle.delete('acme', { reason: 'x' }).then(() => undefined, (err: unknown) => err);
    expect(stopped).to.be.instanceOf(TenantDeletionStopped).and.include({ step: 'drain' });
    expect(stopped).to.have.property('message').that.includes('run the deletion again after 2026-12-01T10:15:00.000Z');
    const row = await requireRow('acme');
    expect(row.state).to.eq('deleting');
    expect(row.lifecycleRecord().operation?.done).to.include.members(['deleting', 'part:ledger', 'part:straggler']);
    // a unit of work admitted before the suspension wrote after its part ran; the final pass after the drain removes it
    ledger.set('acme', 2);

    // measured from the suspension, not from the first call of delete()
    lifecycle.clock += 14 * MINUTE + 30_000;
    await lifecycle.delete('acme', { reason: 'x' });
    expect([(await requireRow('acme')).state, rowsOf('acme')]).to.deep.eq(['deleted', 0]);
  });

  it('runs the parts again before the final pass deletes a row written after their step, so they still read it', async () => {
    await seedTenant({ id: 'acme' });
    lifecycle.drain = 15 * MINUTE;
    await lifecycle.suspend('acme', 'contract ended');
    await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(TenantDeletionStopped);
    await insertLateCustomer();

    lifecycle.clock += 15 * MINUTE;
    await lifecycle.delete('acme', { reason: 'x' });

    expect([(await requireRow('acme')).state, RowReader.seen]).to.deep.eq(['deleted', ['late']]);
  });

  it('runs the parts before the rows again when a deletion that stopped at parts:verify runs again', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    LedgerPart.keepWriting = true;
    await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(TenantDeletionStopped);
    await insertLateCustomer();
    LedgerPart.keepWriting = false;

    await lifecycle.delete('acme', { reason: 'x' });

    expect([(await requireRow('acme')).state, RowReader.seen]).to.deep.eq(['deleted', ['late']]);
  });

  // Every test app sets drainMs 0, so without the absent key a default of 0 would pass.
  it('reads tenancy.lifecycle.drainMs, 15 minutes by default', () => {
    expect(TENANCY_LIFECYCLE_DEFAULTS.drainMs).to.eq(15 * MINUTE);
    expect(lifecycleDrainMs()).to.eq(0);
    const config = DI.get(Configuration);
    if (config === null || config === undefined) throw new Error('no configuration');
    config.set(['tenancy', 'lifecycle', 'drainMs'], undefined);
    try {
      expect(lifecycleDrainMs()).to.eq(15 * MINUTE);
    } finally {
      config.set(['tenancy', 'lifecycle', 'drainMs'], 0);
    }
  });

  it('warns of a drain of 0 in production only', () => {
    expect(drainOffWarning(0, true)).to.include('tenancy.lifecycle.drainMs is 0');
    expect(drainOffWarning(0, false)).to.eq(undefined);
    expect(drainOffWarning(15 * MINUTE, true)).to.eq(undefined);
  });
});

describe('the drain warning at boot', function () {
  this.timeout(60_000);

  const warningsAtBoot = async (env: string, drainMs: number): Promise<string[]> => {
    // Loggers outlive an app: one an earlier app of the process made would still write to that app's targets.
    await Log.clearLoggers();
    const app = await createTestApp({
      env,
      config: {
        logger: { targets: [{ name: 'Memory', type: 'MemoryTarget', layout: '{message}', limit: 500 }], rules: [{ name: '*', level: 'trace', target: 'Memory' }] },
        system: { dirs: SRC_MIGRATION_DIRS },
        db: { MigrationCheck: 'off', StrictTableCheck: false, DefaultConnection: 'lc', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'lc' }], Aliases: { tenancy: 'lc' } },
        tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0, lifecycle: { drainMs } },
      },
    });
    try {
      await app.resolve(Orm);
      const records = DI.get(MemoryTarget)?.getRecords() ?? [];
      return records.filter((r) => r.Variables.logger === 'tenancy-orm' && r.Variables.message.includes('drainMs')).map((r) => r.Variables.level);
    } finally {
      await app.dispose();
    }
  };

  it('logs one warning of a drain of 0 in production, none in a test process', async () => {
    expect(await warningsAtBoot('production', 0)).to.have.lengthOf(1);
    expect(await warningsAtBoot('test', 0)).to.deep.eq([]);
  });
});
