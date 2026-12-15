import 'mocha';
import { expect } from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';

import { deleteWorkflowTenantRows } from '../src/index.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { T0, eventsOf, instance, seedEvent, seedInstance, seedStep, stepsOf } from './support/rows.js';

describe('the workflow rows of a deleted tenant', function () {
  this.timeout(30_000);

  before(async () => {
    await bootTestEnv();
  });

  after(async () => {
    await disposeTestEnv();
  });

  it('deletes the instances of the tenant with their steps and events, and nothing of another one', async () => {
    for (const [id, tenant] of [['wf-acme-1', 'acme'], ['wf-acme-2', 'acme'], ['wf-globex', 'globex'], ['wf-none', null]] as const) {
      await seedInstance(id, { Tenant: tenant });
      await seedStep(id, 1, 'step:one');
      await seedEvent(id, 'approved');
    }

    expect(await deleteWorkflowTenantRows('acme')).to.eq(2);
    expect(await instance('wf-acme-1')).to.eq(undefined);
    expect([...(await stepsOf('wf-acme-2')), ...(await eventsOf('wf-acme-2'))]).to.deep.eq([]);
    for (const id of ['wf-globex', 'wf-none']) {
      expect(await instance(id)).to.not.eq(undefined);
      expect(await stepsOf(id)).to.have.length(1);
      expect(await eventsOf(id)).to.have.length(1);
    }
  });

  it('deletes an instance a worker holds at this moment, and a finished one', async () => {
    await seedInstance('wf-acme-claimed', { Tenant: 'acme', ClaimedBy: 'worker-1', ClaimedUntil: T0 + 60_000, ClaimEpoch: 3 });
    await seedInstance('wf-acme-done', { Tenant: 'acme', Status: 'succeeded', FinishedAt: T0 });
    expect(await deleteWorkflowTenantRows('acme')).to.eq(2);
    expect(await instance('wf-acme-claimed')).to.eq(undefined);
    expect(await instance('wf-acme-done')).to.eq(undefined);
  });

  it('counts the instances of every page it deletes', async () => {
    for (let i = 0; i < 501; i++) await seedInstance(`wf-acme-many-${String(i).padStart(3, '0')}`, { Tenant: 'acme' });
    expect(await deleteWorkflowTenantRows('acme')).to.eq(501);
  });

  it('refuses the rows of no tenant', async () => {
    const refused: unknown = await deleteWorkflowTenantRows('').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(refused).to.be.instanceOf(InvalidArgument);
    expect(await instance('wf-none')).to.not.eq(undefined);
  });

  it('removes and counts on the next call an instance started after the first: the final pass of a deletion', async () => {
    await seedInstance('wf-acme-late', { Tenant: 'acme' });
    await seedStep('wf-acme-late', 1, 'step:one');
    expect(await deleteWorkflowTenantRows('acme')).to.eq(1);
    expect(await deleteWorkflowTenantRows('acme')).to.eq(0);
    expect(await stepsOf('wf-acme-late')).to.deep.eq([]);
  });
});
