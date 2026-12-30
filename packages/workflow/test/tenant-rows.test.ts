import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { RowLease } from '@spinajs/durable';
import { InvalidArgument } from '@spinajs/exceptions';

import { WorkflowNotFound, WorkflowService, deleteWorkflowTenantRows } from '../src/index.js';
import { InstanceStore } from '../src/store.js';
import { LeaseLostError } from '../src/errors.js';
import { workflowDriver } from '../src/sql.js';
import { bootTestEnv, disposeTestEnv, sqlite } from './support/env.js';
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
    for (const [id, tenant] of [['wf-acme-1', 'acme'], ['wf-acme-2', 'acme'], ['wf-acme-eu', 'acme-eu'], ['wf-globex', 'globex'], ['wf-none', null]] as const) {
      await seedInstance(id, { Tenant: tenant });
      await seedStep(id, 1, 'step:one');
      await seedEvent(id, 'approved');
    }

    expect(await deleteWorkflowTenantRows('acme')).to.eq(2);
    for (const id of ['wf-acme-1', 'wf-acme-2']) {
      expect(await instance(id)).to.eq(undefined);
      expect([...(await stepsOf(id)), ...(await eventsOf(id))]).to.deep.eq([]);
    }
    for (const id of ['wf-acme-eu', 'wf-globex', 'wf-none']) {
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

  it('refuses a step or an event written for an instance after it was deleted, so none is left without its instance', async () => {
    await seedInstance('wf-acme-after', { Tenant: 'acme', ClaimedBy: 'worker-1', ClaimedUntil: T0 + 60_000, ClaimEpoch: 2 });
    expect(await deleteWorkflowTenantRows('acme')).to.eq(1);

    const store = new InstanceStore(new RowLease(await workflowDriver()), 'worker-1');
    const journaled: unknown = await store.fenced('wf-acme-after', 2, T0 + 1, () => seedStep('wf-acme-after', 1, 'step:one')).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(journaled).to.be.instanceOf(LeaseLostError);
    const signalled: unknown = await (await DI.resolve(WorkflowService)).signal('wf-acme-after', 'approved', null).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(signalled).to.be.instanceOf(WorkflowNotFound);
    expect([...(await stepsOf('wf-acme-after')), ...(await eventsOf('wf-acme-after'))]).to.deep.eq([]);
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

describe('the workflow rows of a deleted tenant, with a read replica', function () {
  this.timeout(30_000);

  after(async () => {
    await disposeTestEnv();
  });

  it('pages the instances on the primary, where the previous page was deleted', async () => {
    // the replica is an empty :memory: database: a page read routed there fails on the missing table
    await bootTestEnv({ extra: { db: { DefaultConnection: 'sqlite', Connections: [{ ...sqlite('sqlite'), Replicas: [{ Name: 'sqlite-replica' }] }, sqlite('queue')], Aliases: { workflow: 'sqlite' } } } });
    await seedInstance('wf-replica', { Tenant: 'acme' });
    expect(await deleteWorkflowTenantRows('acme')).to.eq(1);
    expect(await deleteWorkflowTenantRows('acme')).to.eq(0);
  });
});
