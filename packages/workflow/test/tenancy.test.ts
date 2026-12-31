import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { resetTracing, useInMemorySpans } from '@spinajs/tracing/testing';
import type { InMemorySpans } from '@spinajs/tracing/testing';
import {
  NoWorkflowTenancy,
  SignalAuthorizer,
  Workflow,
  Workflow_2026_11_26_00_00_00,
  WorkflowDefinition,
  WorkflowService,
  WorkflowTenancy,
  type WorkflowContext,
  type WorkflowEngine,
  type WorkflowInstanceRef,
  type WorkflowVisibility,
  type WorkflowWriteAction,
} from '../src/index.js';
import { WorkflowConnection } from '../src/connection.js';
import { TestSignalAuthorizer } from './support/authorizer.js';
import { engine } from './support/engine.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { instance, seedEvent, seedInstance } from './support/rows.js';

/** The double's scope: a tenant id, ALL for the all-tenants scope, or no store for no scope. */
const scope = new AsyncLocalStorage<string>();
const ALL = '*';
const seenIn: Array<string | undefined> = [];
let confining = false;
let refusing = false;

// DI keeps a registration for the rest of the process: switched off, it answers what NoWorkflowTenancy answers.
class ScopedTenancy extends WorkflowTenancy {
  public tenantForStart(): string | null {
    const store = scope.getStore();
    return confining && store !== undefined && store !== ALL ? store : null;
  }

  public visibility(): WorkflowVisibility {
    const store = scope.getStore();
    if (!confining || store === undefined) return { kind: 'none' };
    return store === ALL ? { kind: 'all' } : { kind: 'tenant', id: store };
  }

  public assertWritable(target: WorkflowInstanceRef, action: WorkflowWriteAction): void {
    const store = scope.getStore();
    if (confining && target.tenant !== null && store !== ALL && target.tenant !== store) throw new Error(`${action} refused: ${target.id} belongs to another tenant`);
  }

  public aroundActivation<T>(target: WorkflowInstanceRef, next: () => Promise<T>): Promise<T> {
    if (refusing && target.tenant !== null) return Promise.reject(new Error('tenant not admitted'));
    return confining && target.tenant !== null ? scope.run(target.tenant, next) : next();
  }

  public entersActivations(): boolean {
    return confining;
  }
}
DI.register(ScopedTenancy).as(WorkflowTenancy);

@Workflow('tn-wait')
export class TnWait extends WorkflowDefinition<null, string> {
  public async run(ctx: WorkflowContext<null>): Promise<string> {
    seenIn.push(scope.getStore());
    await ctx.waitForEvent('go');
    seenIn.push(scope.getStore());
    return 'done';
  }
}

@Workflow('tn-permitted')
export class TnPermitted extends WorkflowDefinition<null, string> {
  public async run(ctx: WorkflowContext<null>): Promise<string> {
    await ctx.waitForEvent('go', { permission: 'p' });
    return 'done';
  }
}

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => 'done',
    (err: unknown) => err,
  );

describe('workflow instances and tenants', () => {
  let service: WorkflowService;
  let r1: WorkflowEngine;

  beforeEach(async () => {
    seenIn.length = 0;
    await bootTestEnv();
    service = await DI.resolve(WorkflowService);
    r1 = await engine();
  });

  afterEach(() => {
    confining = false;
    refusing = false;
  });

  after(disposeTestEnv);

  it('records no tenant and runs as before by default', async () => {
    const { id } = await scope.run('acme', () => service.start('tn-wait', null));
    expect((await instance(id)).Tenant).to.eq(null);
    await r1.tick();
    await service.signal(id, 'go', null);
    await r1.tick();

    expect((await instance(id)).Status).to.eq('completed');
    expect(seenIn).to.deep.eq([undefined, undefined, undefined]);
    expect((await service.get(id))?.id).to.eq(id);
    expect((await service.list({})).map((v) => v.id)).to.deep.eq([id]);

    const none = new NoWorkflowTenancy();
    expect(none.tenantForStart()).to.eq(null);
    expect(none.visibility()).to.deep.eq({ kind: 'none' });
    expect(none.entersActivations()).to.eq(false);
    expect(() => none.assertWritable({ id: 'x', tenant: null }, 'signal')).to.not.throw();
    expect(() => none.assertWritable({ id: 'x', tenant: 'acme' }, 'signal')).to.throw(InvalidOperation, `workflow instance 'x' belongs to tenant "acme"; import @spinajs/tenancy/workflow to signal it`);
    expect(await none.aroundActivation({ id: 'x', tenant: null }, () => Promise.resolve(scope.getStore()))).to.eq(undefined);
  });

  it('records the tenant at start and runs every activation inside it', async () => {
    confining = true;
    const { id } = await scope.run('acme', () => service.start('tn-wait', null));
    expect((await instance(id)).Tenant).to.eq('acme');

    await r1.tick();
    await scope.run('acme', () => service.signal(id, 'go', null));
    await r1.tick();

    expect((await instance(id)).Status).to.eq('completed');
    expect(seenIn).to.deep.eq(['acme', 'acme', 'acme']);
  });

  it('leaves an instance of a tenant due when no tenancy enters activations', async () => {
    confining = true;
    const { id: acme } = await scope.run('acme', () => service.start('tn-wait', null));
    const { id: global } = await service.start('tn-wait', null);
    // a tenant's instance that a signal reached while it was being parked: the signalled-wait query finds it
    await seedInstance('acme-signalled', { Workflow: 'tn-wait', Tenant: 'acme', Status: 'waiting', WaitingFor: 'go' });
    await seedEvent('acme-signalled', 'go');
    confining = false;
    // one activation per tick on SQLite: further ticks would run a tenant's instance if it were due here
    for (let i = 0; i < 3; i++) await r1.tick();

    // only the instance of no tenant ran; the tenant's are not even claimed
    expect(seenIn).to.deep.eq([undefined]);
    expect((await instance(global)).Status).to.eq('waiting');
    for (const id of [acme, 'acme-signalled']) {
      const row = await instance(id);
      expect([row.Status, row.ClaimedBy]).to.deep.eq([id === acme ? 'running' : 'waiting', null]);
    }
  });

  it('keeps an instance whose tenant cannot be entered claimed and unchanged until its lease expires', async () => {
    confining = true;
    const { id } = await scope.run('acme', () => service.start('tn-wait', null));
    refusing = true;
    await r1.tick();
    const row = await instance(id);
    expect(seenIn).to.deep.eq([]);
    expect([row.Status, row.Error ?? null]).to.deep.eq(['running', null]);
    expect(row.ClaimedBy).to.not.eq(null);
  });

  it('refuses a signal, a cancel, a retry and a second start from another tenant, and hides the instance there', async () => {
    confining = true;
    const { id } = await scope.run('acme', () => service.start('tn-wait', null));

    const writes: (() => Promise<unknown>)[] = [() => service.signal(id, 'go', null), () => service.cancel(id), () => service.retry(id), () => service.start('tn-wait', null, { id })];
    for (const write of writes) {
      expect(String(await failureOf(scope.run('globex', write)))).to.match(/refused: .* belongs to another tenant/);
    }
    expect((await instance(id)).CancelRequested).to.eq(false);
    expect(await scope.run('globex', () => service.get(id))).to.eq(undefined);
    expect(await scope.run('globex', () => service.list({}))).to.deep.eq([]);
    expect((await scope.run('acme', () => service.list({}))).map((v) => v.id)).to.deep.eq([id]);
    expect(await scope.run('acme', () => service.signal(id, 'go', null))).to.deep.eq({ accepted: true });
  });

  it('shows code with no scope only the instances of no tenant, and every instance across all tenants', async () => {
    confining = true;
    const { id: acme } = await scope.run('acme', () => service.start('tn-wait', null));
    const { id: global } = await service.start('tn-wait', null);

    expect(await service.get(acme)).to.eq(undefined);
    expect(await service.details(acme)).to.eq(undefined);
    expect((await service.list({})).map((v) => v.id)).to.deep.eq([global]);
    expect(String(await failureOf(service.signal(acme, 'go', null)))).to.match(/refused: .* belongs to another tenant/);

    expect((await scope.run(ALL, () => service.list({}))).map((v) => v.id)).to.have.members([acme, global]);
    expect((await scope.run(ALL, () => service.get(acme)))?.id).to.eq(acme);
  });

  it("checks a signer in the instance's tenant, whatever scope signals", async () => {
    TestSignalAuthorizer.reset();
    await bootTestEnv({ register: () => DI.register(TestSignalAuthorizer).as(SignalAuthorizer) });
    service = await DI.resolve(WorkflowService);
    r1 = await engine();
    confining = true;
    const { id } = await scope.run('acme', () => service.start('tn-permitted', null));
    await r1.tick();
    TestSignalAuthorizer.decide = () => scope.getStore() === 'acme';
    expect(await scope.run(ALL, () => service.signal(id, 'go', null))).to.deep.eq({ accepted: true });
    expect(TestSignalAuthorizer.calls).to.have.length(1);
    TestSignalAuthorizer.reset();
  });

  it('adds the tenant column to instances of the old shape, which run with no tenant', async () => {
    const migration = new Workflow_2026_11_26_00_00_00();
    const driver = (await DI.resolve(WorkflowConnection)).root;
    // seeded first: the model writes every column it knows, Tenant among them
    await seedInstance('old-1', { Workflow: 'tn-wait' });
    await migration.down(driver);
    expect(Object.keys((await driver.select<object[]>().from('__workflow').where('Id', 'old-1'))[0])).to.not.include('Tenant');
    await migration.up(driver);
    confining = true;

    expect((await instance('old-1')).Tenant).to.eq(null);
    expect((await service.list({})).map((v) => v.id)).to.deep.eq(['old-1']);
    await r1.tick();
    expect(seenIn).to.deep.eq([undefined]);
  });

  describe('the activation span', () => {
    let spans: InMemorySpans;

    beforeEach(() => {
      spans = useInMemorySpans();
    });

    afterEach(() => spans.detach());

    after(() => resetTracing());

    it('carries spina.tenant.id from the instance row, and an instance of no tenant none', async () => {
      confining = true;
      await seedInstance('span-acme', { Workflow: 'tn-wait', Tenant: 'acme' });
      await seedInstance('span-none', { Workflow: 'tn-wait' });
      await r1.tick();
      await r1.tick();

      expect(spans.byName('workflow tn-wait').map((x) => x.attributes['spina.tenant.id'])).to.have.members(['acme', undefined]);
    });
  });
});
