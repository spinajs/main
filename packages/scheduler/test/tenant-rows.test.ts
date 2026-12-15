import 'mocha';
import { expect } from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';
import { MigrationTransactionMode } from '@spinajs/orm';

import { RunAttemptModel, RunLogModel, RunModel, RunStepModel, ScheduleModel, appendJournalRow, deleteScheduleTenantRows } from '../src/index.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { queuedRun } from './support/fixtures.js';

const T = Date.parse('2026-01-05T10:00:00Z');

const instance = (name: string, tenant: string): Promise<ScheduleModel> =>
  ScheduleModel.create({ Name: name, Tenant: tenant, Definition: {}, DefinitionHash: 'h', NextRunAt: T, Paused: false, HardPaused: false, ConsecutiveFailures: 0, Orphaned: false, UpdatedAt: T });

async function withChildren(run: RunModel): Promise<RunModel> {
  await RunAttemptModel.create({ RunId: run.Id, Attempt: 1, StartedAt: T, Status: 'running' });
  await RunStepModel.create({ RunId: run.Id, Attempt: 1, Seq: 1, Name: 'one', Status: 'running', Weight: 1, StartedAt: T, Progress: 0, ResultStored: false });
  await appendJournalRow({ RunId: run.Id, Schedule: run.Schedule, Seq: 1, Attempt: 1, Ts: T, Kind: 'status', Data: { type: 'status', status: 'running', reason: null } });
  return run;
}

const runIdsOf = async (model: typeof RunAttemptModel | typeof RunStepModel | typeof RunLogModel): Promise<string[]> => (await model.all()).map((row) => row.RunId).sort();

describe('the scheduler rows of a deleted tenant', function () {
  this.timeout(30_000);

  before(async () => {
    await bootTestEnv();
  });

  after(async () => {
    await disposeTestEnv();
  });

  it('deletes the instances and runs of the tenant, and nothing of another tenant or of no tenant', async () => {
    for (const tenant of ['acme', 'globex', '']) await instance('report', tenant);
    await withChildren(await queuedRun('report', T, { Tenant: 'acme' }));
    await queuedRun('report', T, { Tenant: 'acme' });
    const globex = await withChildren(await queuedRun('report', T, { Tenant: 'globex' }));
    const global = await withChildren(await queuedRun('report', T));

    expect(await deleteScheduleTenantRows('acme')).to.eq(3);
    expect((await ScheduleModel.all()).map((s) => s.Tenant || '-').sort()).to.deep.eq(['-', 'globex']);
    expect((await RunModel.all()).map((r) => r.Tenant ?? '-').sort()).to.deep.eq(['-', 'globex']);
    const kept = [global.Id, globex.Id].sort();
    expect(await runIdsOf(RunAttemptModel)).to.deep.eq(kept);
    expect(await runIdsOf(RunStepModel)).to.deep.eq(kept);
    expect(await runIdsOf(RunLogModel)).to.deep.eq(kept);
    expect(await deleteScheduleTenantRows('acme')).to.eq(0);
  });

  it('removes and counts on the next call what was written after the first: the final pass of a deletion', async () => {
    // a replica that still served acme: an instance and a run written after the part ran
    await instance('nightly', 'acme');
    await queuedRun('nightly', T, { Tenant: 'acme' });
    expect(await deleteScheduleTenantRows('acme')).to.eq(2);
    expect(await deleteScheduleTenantRows('acme')).to.eq(0);
    expect((await RunModel.all()).filter((r) => r.Tenant === 'acme')).to.deep.eq([]);
  });

  it('refuses the rows of no tenant', async () => {
    const refused: unknown = await deleteScheduleTenantRows('').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(refused).to.be.instanceOf(InvalidArgument);
    expect(await ScheduleModel.where('Tenant', '')).to.have.length(1);
  });

  it('removes and counts in the final pass what a run in flight wrote after its run was deleted', async () => {
    await instance('late', 'acme');
    const run = await queuedRun('late', T, { Tenant: 'acme', Status: 'running' });
    expect(await deleteScheduleTenantRows('acme')).to.eq(2);
    // what RunExecutor.attempt() and RunContext.step() still write
    await withChildren(run);
    expect(await deleteScheduleTenantRows('acme')).to.eq(3);
    expect(await deleteScheduleTenantRows('acme')).to.eq(0);
    for (const model of [RunAttemptModel, RunStepModel, RunLogModel]) expect(await runIdsOf(model)).to.not.include(run.Id);
    expect(await runIdsOf(RunAttemptModel)).to.have.length(2);
  });

  it('removes more than one page of runs in one call', async () => {
    for (let i = 0; i < 501; i++) await queuedRun('report', T, { Tenant: 'paged' });
    expect(await deleteScheduleTenantRows('paged')).to.eq(501);
    expect((await RunModel.all()).filter((r) => r.Tenant === 'paged')).to.deep.eq([]);
  });
});

describe('the scheduler rows of a deleted tenant, with a read replica', function () {
  this.timeout(30_000);

  const sqlite = (name: string) => ({ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: name, Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } });

  before(async () => {
    // the replica is an empty database of its own: a select routed to it fails on the missing table
    await bootTestEnv({ extra: { db: { DefaultConnection: 'sqlite', Connections: [{ ...sqlite('sqlite'), Replicas: [{ Name: 'sqlite-replica' }] }, sqlite('queue')] } } });
  });

  after(async () => {
    await disposeTestEnv();
  });

  it('reads the runs on the primary, where they were written', async () => {
    await instance('report', 'acme');
    const run = await withChildren(await queuedRun('report', T, { Tenant: 'acme' }));
    expect(await deleteScheduleTenantRows('acme')).to.eq(2);
    expect(await RunModel.where('Id', run.Id).onPrimary()).to.deep.eq([]);
  });
});
