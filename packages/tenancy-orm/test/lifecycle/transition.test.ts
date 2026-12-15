import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { ConcurrencyConflict, InvalidOperation } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';
import { TenantUnavailable, admitTenant, tenantRegistry } from '@spinajs/tenancy';

import { TENANTS_TABLE, TenantLifecycle, TenantModel, TenantStateService } from '../../src/index.js';
import type { TenantLifecycleState } from '../../src/index.js';
import { claimLifecycle } from '../../src/lifecycle/lease.js';
import { requireRow, tenancyDriver, writeLifecycle } from '../../src/lifecycle/record.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootRowApp, seedLifecycle } from './support/app.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const DELETION: TenantLifecycleState = { operation: { kind: 'delete', done: [], startedAt: '2026-12-01T00:00:00.000Z', reason: 'contract ended' } };
const STARTED = 'the deletion of tenant "acme" started at 2026-12-01T00:00:00.000Z; a deletion is finished, not resumed';

/** A deletion records itself after this call read the row and before its update. */
class DeletionStartsMeanwhile extends TenantStateService {
  protected override async current(id: string): Promise<TenantModel> {
    const row = await super.current(id);
    if (row.state === 'suspended') await seedLifecycle(id, DELETION);
    return row;
  }
}

/** A deletion takes over an abandoned provisioning after this call read the row and before its update. */
class TakenOverMeanwhile extends TenantStateService {
  protected override async current(id: string): Promise<TenantModel> {
    const row = await super.current(id);
    if (row.state === 'provisioning') await seedLifecycle(id, DELETION);
    return row;
  }
}

/** The provisioning writes its record (a step it finished) after this call read the row and before its update. */
class ProvisionStepMeanwhile extends TenantStateService {
  public static pending = false;

  protected override async current(id: string): Promise<TenantModel> {
    const row = await super.current(id);
    if (ProvisionStepMeanwhile.pending && row.state === 'provisioning') {
      ProvisionStepMeanwhile.pending = false;
      await seedLifecycle(id, { operation: { kind: 'provision', done: ['place'], startedAt: '2026-12-01T00:00:00.000Z' } });
    }
    return row;
  }
}

/** An export writes its record after this call read the row and before its update. */
class ExportedMeanwhile extends TenantStateService {
  public static pending = false;

  protected override async current(id: string): Promise<TenantModel> {
    const row = await super.current(id);
    if (ExportedMeanwhile.pending && row.state === 'suspended') {
      ExportedMeanwhile.pending = false;
      const lease = await claimLifecycle(id, () => Date.now());
      await writeLifecycle(id, { exports: [{ fs: 'exports', path: 'acme-2', at: '2026-12-02T00:00:00.000Z' }] }, lease.fence);
      await lease.release();
    }
    return row;
  }
}

describe('moving a tenant through TenantStateService while its deletion started', function () {
  this.timeout(30_000);
  let app: TestApp;
  let lifecycle: TenantLifecycle;
  let states: TenantStateService;

  before(async () => {
    app = await bootRowApp();
    lifecycle = await app.resolve(TenantLifecycle);
    states = await app.resolve(TenantStateService);
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    (await tenantRegistry()).invalidate();
  });

  async function suspendedForDeletion(): Promise<void> {
    await seedTenant({ id: 'acme' });
    await lifecycle.suspend('acme', 'unpaid');
    await seedLifecycle('acme', DELETION);
  }

  it('refuses to move a suspended tenant whose deletion started to active, and leaves its row as it was', async () => {
    await suspendedForDeletion();
    const before = await requireRow('acme');

    await expect(states.transition('acme', 'active')).to.be.rejectedWith(InvalidOperation, STARTED);
    const after = await requireRow('acme');
    expect(after.state).to.eq('suspended');
    expect(after.suspensionRecord()).to.deep.eq(before.suspensionRecord());
    expect(after.lifecycleRecord()).to.deep.eq(DELETION);
    await expect(admitTenant('acme')).to.be.rejectedWith(TenantUnavailable, 'is suspended');
  });

  it('never activates a provisioning that a deletion took over', async () => {
    await seedTenant({ id: 'acme', state: 'provisioning' });
    await seedLifecycle('acme', DELETION);

    await expect(states.transition('acme', 'active')).to.be.rejectedWith(InvalidOperation, STARTED);
    expect((await requireRow('acme')).state).to.eq('provisioning');
  });

  it('refuses the move of a provisioning to active when a deletion took it over after the move read the row', async () => {
    await seedTenant({ id: 'acme', state: 'provisioning' });

    await expect(new TakenOverMeanwhile().transition('acme', 'active')).to.be.rejectedWith(ConcurrencyConflict, 'the deletion of tenant "acme" started while it was activated; the deletion goes on and the tenant stays provisioning');
    const after = await requireRow('acme');
    expect([after.state, after.lifecycleRecord().operation?.kind]).to.deep.eq(['provisioning', 'delete']);

    await lifecycle.delete('acme', { reason: 'contract ended' });
    expect((await requireRow('acme')).state).to.eq('deleted');
  });

  it('refuses the move of a provisioning that a deletion took over through the model', async () => {
    await seedTenant({ id: 'acme', state: 'provisioning' });
    await seedLifecycle('acme', DELETION);
    const row = await requireRow('acme');

    await expect(row.writeActivation()).to.be.rejectedWith(InvalidOperation, STARTED);
    expect((await requireRow('acme')).state).to.eq('provisioning');
  });

  it('asks for a retry when the provisioning rewrote its record after the move of a provisioning read the row', async () => {
    await seedTenant({ id: 'acme', state: 'provisioning' });
    ProvisionStepMeanwhile.pending = true;

    await expect(new ProvisionStepMeanwhile().transition('acme', 'active')).to.be.rejectedWith(ConcurrencyConflict, 'tenancy-orm: tenant "acme" left state provisioning or had its lifecycle record rewritten while it was moved to active');
    expect((await requireRow('acme')).state).to.eq('provisioning');
    expect((await states.transition('acme', 'active')).state).to.eq('active');
  });

  it('names a lifecycle record of a provisioning written by hand in another JSON form', async () => {
    await seedTenant({ id: 'acme', state: 'provisioning' });
    await (await tenancyDriver()).update().in(TENANTS_TABLE).update({ lifecycle: '{"migrated": ["Docs_2026_12_01_00_00_01"]}' }).where('id', 'acme');

    await expect(states.transition('acme', 'active')).to.be.rejectedWith(InvalidOperation, 'is not in the form tenancy-orm writes, so a move to active cannot compare it');
    expect((await requireRow('acme')).state).to.eq('provisioning');
  });

  it('refuses the same move through the model', async () => {
    await suspendedForDeletion();
    const row = await requireRow('acme');

    await expect(row.writeSuspension('active', null)).to.be.rejectedWith(InvalidOperation, STARTED);
    expect(row.state).to.eq('suspended');
    const after = await requireRow('acme');
    expect(after.state).to.eq('suspended');
    expect(after.suspensionRecord()?.reason).to.eq('unpaid');
  });

  it('moves a plainly suspended tenant to active and leaves no suspension record behind', async () => {
    await seedTenant({ id: 'acme' });
    await lifecycle.suspend('acme', 'unpaid');

    expect((await states.transition('acme', 'active')).state).to.eq('active');
    const after = await requireRow('acme');
    expect(after.suspensionRecord()).to.eq(undefined);
    expect((await admitTenant('acme')).state).to.eq('active');
  });

  it('lets a deletion that recorded itself win over a concurrent move to active', async () => {
    for (let round = 0; round < 5; round++) {
      await clearTenants();
      await suspendedForDeletion();

      const [toActive, toDeleting] = await Promise.allSettled([states.transition('acme', 'active'), states.transition('acme', 'deleting')]);
      expect(toActive.status).to.eq('rejected');
      expect(toActive.status === 'rejected' ? toActive.reason : undefined).to.be.instanceOf(InvalidOperation);
      expect(toDeleting.status).to.eq('fulfilled');
      expect((await requireRow('acme')).state).to.eq('deleting');
    }
  });

  it('refuses the move to active when the deletion records itself after the move read the row, and the deletion goes on', async () => {
    await seedTenant({ id: 'acme' });
    await lifecycle.suspend('acme', 'unpaid');

    await expect(new DeletionStartsMeanwhile().transition('acme', 'active')).to.be.rejectedWith(ConcurrencyConflict, 'the deletion of tenant "acme" started while it was resumed');
    const after = await requireRow('acme');
    expect([after.state, after.lifecycleRecord().operation?.kind, after.suspensionRecord()?.reason]).to.deep.eq(['suspended', 'delete', 'unpaid']);

    await lifecycle.delete('acme', { reason: 'contract ended' });
    expect((await requireRow('acme')).state).to.eq('deleted');
  });

  it('names a lifecycle record written by hand in another JSON form instead of asking for a retry', async () => {
    await seedTenant({ id: 'acme' });
    await lifecycle.suspend('acme', 'unpaid');
    await (await tenancyDriver()).update().in(TENANTS_TABLE).update({ lifecycle: '{"migrated": ["Docs_2026_12_01_00_00_01"]}' }).where('id', 'acme');

    await expect(states.transition('acme', 'active')).to.be.rejectedWith(InvalidOperation, 'is not in the form tenancy-orm writes');
    expect((await requireRow('acme')).state).to.eq('suspended');
  });

  it('moves a suspended tenant whose record an earlier operation wrote to active', async () => {
    await seedTenant({ id: 'acme' });
    await seedLifecycle('acme', { exports: [{ fs: 'exports', path: 'acme-1', at: '2026-12-01T00:00:00.000Z' }] });
    await lifecycle.suspend('acme', 'unpaid');

    expect((await states.transition('acme', 'active')).state).to.eq('active');
    expect((await requireRow('acme')).lifecycleRecord().exports?.length).to.eq(1);
  });

  it('asks for a retry when an operation rewrote the record after the move read the row', async () => {
    await seedTenant({ id: 'acme' });
    await lifecycle.suspend('acme', 'unpaid');
    ExportedMeanwhile.pending = true;

    await expect(new ExportedMeanwhile().transition('acme', 'active')).to.be.rejectedWith(ConcurrencyConflict, 'left state suspended or had its lifecycle record rewritten while it was moved to active');
    expect((await requireRow('acme')).state).to.eq('suspended');
    expect((await states.transition('acme', 'active')).state).to.eq('active');
  });

  it('keeps the conflict for a tenant another call moved first', async () => {
    await seedTenant({ id: 'acme' });
    await lifecycle.suspend('acme', 'unpaid');
    const both = await Promise.allSettled([states.transition('acme', 'active'), states.transition('acme', 'active')]);
    expect(both.map((r) => r.status).sort()).to.deep.eq(['fulfilled', 'rejected']);
    const lost = both.find((r) => r.status === 'rejected');
    expect(lost?.status === 'rejected' ? lost.reason : undefined).to.be.instanceOf(ConcurrencyConflict);
    expect((await requireRow('acme')).suspensionRecord()).to.eq(undefined);
  });
});
