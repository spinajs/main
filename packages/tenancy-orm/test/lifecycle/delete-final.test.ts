import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import type { TestApp } from '@spinajs/testing';
import { TenantDataPart, TenantUnavailable, admitTenant, assertDeletingTenant } from '@spinajs/tenancy';
import type { TenantDataPartContext } from '@spinajs/tenancy';

import { DefaultTenantLifecycle, TENANCY_LIFECYCLE_DEFAULTS, TenantDeletionStopped, TenantLifecycleEvents, lifecycleDrainMs } from '../../src/index.js';
import { drainOffWarning } from '../../src/lifecycle/delete.js';
import { requireRow } from '../../src/lifecycle/record.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootRowApp } from './support/app.js';
import { RecordedEvents } from './support/events.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const MINUTE = 60_000;

/** A control-plane store of rows by tenant, as the outbox, the sessions or the scheduler keep them. */
const ledger = new Map<string, number>();
const rowsOf = (tenant: string): number => ledger.get(tenant) ?? 0;

class LedgerPart extends TenantDataPart {
  /** A writer that does not end: it adds a row after every sweep. */
  public static keepWriting = false;
  public readonly name = 'ledger';
  public readonly order = 900;
  public readonly module = 'test:ledger';

  public purge(context: TenantDataPartContext): Promise<void> {
    assertDeletingTenant(context, 'the ledger rows');
    ledger.delete(context.tenant.id);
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

describe('the final pass of a deletion (fix pass 4, READ-H2-3)', function () {
  this.timeout(60_000);
  let app: TestApp;
  let lifecycle: Clocked;

  before(async () => {
    app = await bootRowApp({}, (c) => {
      c.register(RecordedEvents).as(TenantLifecycleEvents);
      c.register(LedgerPart).as(TenantDataPart);
      c.register(Straggler).as(TenantDataPart);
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
    lifecycle = new Clocked();
  });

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

    // measured from the suspension, not from the first call of delete()
    lifecycle.clock += 14 * MINUTE + 30_000;
    await lifecycle.delete('acme', { reason: 'x' });
    expect([(await requireRow('acme')).state, rowsOf('acme')]).to.deep.eq(['deleted', 0]);
  });

  // Fix pass 5 (READ-H3-8): every test app sets drainMs 0, so without this a default of 0 would pass.
  it('reads tenancy.lifecycle.drainMs, 15 minutes by default', () => {
    expect(TENANCY_LIFECYCLE_DEFAULTS.drainMs).to.eq(15 * MINUTE);
    expect(lifecycleDrainMs()).to.eq(0);
  });

  it('warns of a drain of 0 in production only', () => {
    expect(drainOffWarning(0, true)).to.include('tenancy.lifecycle.drainMs is 0');
    expect(drainOffWarning(0, false)).to.eq(undefined);
    expect(drainOffWarning(15 * MINUTE, true)).to.eq(undefined);
  });
});
