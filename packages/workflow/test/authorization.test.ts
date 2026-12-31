import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { DenyAllSignalAuthorizer, NoWorkflowTenancy, SignalAuthorizer, Workflow, WorkflowDefinition, WorkflowEngine, WorkflowLifecycleListener, WorkflowService, WorkflowTenancy, type WorkflowContext, type WorkflowInstanceRef } from '../src/index.js';
import { WorkflowConnection } from '../src/connection.js';
import { activation } from './support/activation.js';
import { TestSignalAuthorizer } from './support/authorizer.js';
import { engine } from './support/engine.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { eventsOf, instance, pick, rejects, seedEvent, seedInstance, stepsOf, T0 } from './support/rows.js';

@Workflow('au-approval')
export class AuApproval extends WorkflowDefinition<number, { by: string | null; note: string | null }> {
  public async run(ctx: WorkflowContext<number>): Promise<{ by: string | null; note: string | null }> {
    const e = await ctx.waitForEvent<string>('approved', { permission: 'orders:approve', resource: { order: ctx.input } });
    return { by: e?.principal ?? null, note: e?.payload ?? null };
  }
}

@Workflow('au-plain')
export class AuPlain extends WorkflowDefinition<null, string | null> {
  public async run(ctx: WorkflowContext<null>): Promise<string | null> {
    const e = await ctx.waitForEvent<string>('note');
    return e?.payload ?? null;
  }
}

@Workflow('au-stages')
export class AuStages extends WorkflowDefinition<null, string> {
  public async run(ctx: WorkflowContext<null>): Promise<string> {
    await ctx.waitForEvent('approved', { permission: 'stage:one' });
    await ctx.waitForEvent('approved', { permission: 'stage:two' });
    return 'done';
  }
}

@Workflow('au-dated')
export class AuDated extends WorkflowDefinition<null, string | null> {
  public async run(ctx: WorkflowContext<null>): Promise<string | null> {
    const e = await ctx.waitForEvent<string>('approved', { permission: 'p', resource: { at: new Date(T0), skip: undefined } });
    return e?.payload ?? null;
  }
}

describe('permissioned signals (D7)', () => {
  let service: WorkflowService;
  let r1: WorkflowEngine;

  beforeEach(async () => {
    TestSignalAuthorizer.reset();
    await bootTestEnv({ register: () => DI.register(TestSignalAuthorizer).as(SignalAuthorizer) });
    service = await DI.resolve(WorkflowService);
    r1 = await engine();
  });
  after(disposeTestEnv);

  it('fails closed: a permissioned signal nobody allows is rejected and the workflow keeps waiting', async () => {
    const { id } = await service.start('au-approval', 7);
    await service.signal(id, 'approved', 'go', { principal: 'alice' });
    await r1.tick();
    expect(pick(await instance(id), 'Status', 'WaitingFor')).to.deep.equal({ Status: 'waiting', WaitingFor: 'approved' });
    expect((await eventsOf(id)).map((e) => e.State)).to.deep.equal(['rejected']);
    expect(await new DenyAllSignalAuthorizer().authorize()).to.equal(false);
  });

  it("an allowed principal's signal is consumed; the authorizer sees principal, permission, resource and context", async () => {
    TestSignalAuthorizer.decide = (principal) => principal === 'boss';
    const { id } = await service.start('au-approval', 7);
    await service.signal(id, 'approved', 'ship it', { principal: 'boss' });
    await r1.tick();
    expect((await instance(id)).Result).to.deep.equal({ by: 'boss', note: 'ship it' });
    expect(TestSignalAuthorizer.calls).to.deep.equal([['boss', 'orders:approve', { order: 7 }, { instanceId: id, workflow: 'au-approval', event: 'approved' }]]);
  });

  it('an engine registered in a child container asks the authorizer and the tenancy of that container and tells the listeners of the root', async () => {
    const entered: string[] = [];
    const told: string[] = [];
    class ChildListener extends WorkflowLifecycleListener {
      public on(): Promise<void> {
        told.push('child');
        return Promise.resolve();
      }
    }
    class RootListener extends WorkflowLifecycleListener {
      public on(event: { type: string }): Promise<void> {
        told.push(event.type);
        return Promise.resolve();
      }
    }
    DI.register(RootListener).as(WorkflowLifecycleListener);
    class ChildAuthorizer extends SignalAuthorizer {
      public authorize(): Promise<boolean> {
        return Promise.resolve(true);
      }
    }
    class ChildTenancy extends NoWorkflowTenancy {
      public aroundActivation<T>(i: WorkflowInstanceRef, next: () => Promise<T>): Promise<T> {
        entered.push(i.id);
        return next();
      }
    }
    const child = DI.child();
    child.register(WorkflowEngine).asSelf();
    child.register(ChildAuthorizer).as(SignalAuthorizer);
    child.register(ChildTenancy).as(WorkflowTenancy);
    child.register(ChildListener).as(WorkflowLifecycleListener);
    try {
      const { id } = await service.start('au-approval', 7);
      await service.signal(id, 'approved', 'go', { principal: 'alice' });
      await (await child.resolve(WorkflowEngine, [{ replicaId: 'child' }])).tick();
      expect([(await instance(id)).Status, entered, TestSignalAuthorizer.calls]).to.deep.equal(['completed', [id], []]);
      expect(told).to.deep.equal(['instance.started', 'instance.signalled', 'step.finished', 'instance.finished']);
    } finally {
      DI.unregister(WorkflowLifecycleListener, RootListener);
      await child.dispose();
    }
  });

  it("a denied principal's event is rejected and the next allowed one completes the wait", async () => {
    TestSignalAuthorizer.decide = (principal) => principal === 'boss';
    const { id } = await service.start('au-approval', 7);
    await service.signal(id, 'approved', 'sneaky', { principal: 'mallory' });
    await r1.tick();
    expect(pick(await instance(id), 'Status', 'WaitingFor')).to.deep.equal({ Status: 'waiting', WaitingFor: 'approved' });
    await service.signal(id, 'approved', 'ok', { principal: 'boss' });
    await r1.tick();
    expect((await instance(id)).Result).to.deep.equal({ by: 'boss', note: 'ok' });
    expect((await eventsOf(id)).map((e) => [e.Principal, e.State])).to.deep.equal([
      ['mallory', 'rejected'],
      ['boss', 'consumed'],
    ]);
  });

  it('a replay asks with the permission and resource the first run recorded', async () => {
    TestSignalAuthorizer.decide = (principal) => principal === 'boss';
    const { id } = await service.start('au-approval', 7);
    await r1.tick();
    expect(pick((await stepsOf(id))[0], 'Status', 'Meta')).to.deep.equal({ Status: 'pending', Meta: { timeoutAt: null, permission: 'orders:approve', resource: { order: 7 }, after: 0, call: 1 } });
    await service.signal(id, 'approved', 'later', { principal: 'boss' });
    await r1.tick();
    expect((await instance(id)).Result).to.deep.equal({ by: 'boss', note: 'later' });
    expect(TestSignalAuthorizer.calls.map((c) => c.slice(1, 3))).to.deep.equal([
      ['orders:approve', { order: 7 }],
      ['orders:approve', { order: 7 }],
    ]);
  });

  it('a failing authorizer decides nothing: the event stays pending, the instance waiting, and a healthy one consumes it later', async () => {
    const { id } = await service.start('au-approval', 7);
    await r1.tick();
    TestSignalAuthorizer.decide = () => {
      throw new Error('authz backend down');
    };
    await seedEvent(id, 'approved', { Payload: 'go', Principal: 'boss' });
    await r1.tick();
    expect(pick(await instance(id), 'Status', 'WaitingFor', 'Error', 'ClaimedBy')).to.deep.equal({ Status: 'waiting', WaitingFor: 'approved', Error: null, ClaimedBy: null });
    expect((await eventsOf(id)).map((e) => e.State)).to.deep.equal(['pending']);
    TestSignalAuthorizer.decide = (principal) => principal === 'boss';
    await r1.tick();
    expect((await instance(id)).Result).to.deep.equal({ by: 'boss', note: 'go' });
  });

  it('only true allows', async () => {
    TestSignalAuthorizer.decide = () => 'yes' as unknown as boolean;
    const { id } = await service.start('au-approval', 7);
    await service.signal(id, 'approved', 'go', { principal: 'boss' });
    await r1.tick();
    expect((await eventsOf(id)).map((e) => e.State)).to.deep.equal(['rejected']);
  });

  it('the authorizer gets the JSON form of the resource on the first run as on a replay', async () => {
    TestSignalAuthorizer.decide = () => false;
    const { id } = await service.start('au-dated', null);
    await service.signal(id, 'approved', 'a');
    await r1.tick();
    await seedEvent(id, 'approved', { Payload: 'b' });
    await r1.tick();
    expect(TestSignalAuthorizer.calls.map((c) => c[2])).to.deep.equal([{ at: new Date(T0).toISOString() }, { at: new Date(T0).toISOString() }]);
  });

  it('refuses a resource JSON cannot represent and an empty permission, before anything is journaled', async () => {
    await seedInstance('bad');
    const h = await activation('bad');
    expect(await rejects(h.ctx.waitForEvent('a', { permission: 'p', resource: { n: 1n } }))).to.be.instanceOf(InvalidArgument);
    expect(await rejects(h.ctx.waitForEvent('b', { permission: '' }))).to.be.instanceOf(InvalidArgument);
    await h.release();
    expect(await stepsOf('bad')).to.have.length(0);
  });

  it('a wait without a permission never asks the authorizer', async () => {
    TestSignalAuthorizer.decide = () => {
      throw new Error('must not be asked');
    };
    const { id } = await service.start('au-plain', null);
    await service.signal(id, 'note', 'hello');
    await r1.tick();
    expect((await instance(id)).Result).to.equal('hello');
    expect(TestSignalAuthorizer.calls).to.deep.equal([]);
  });

  it('a signal to a pending permissioned wait the authorizer refuses is answered forbidden and not stored', async () => {
    TestSignalAuthorizer.decide = (principal) => principal === 'boss';
    const { id } = await service.start('au-approval', 7);
    await r1.tick();
    expect(await service.signal(id, 'approved', 'sneaky', { principal: 'mallory' })).to.deep.equal({ accepted: false, reason: 'forbidden' });
    expect(await eventsOf(id)).to.deep.equal([]);
    expect(pick(await instance(id), 'Status', 'WaitingFor')).to.deep.equal({ Status: 'waiting', WaitingFor: 'approved' });
    expect(TestSignalAuthorizer.calls).to.deep.equal([['mallory', 'orders:approve', { order: 7 }, { instanceId: id, workflow: 'au-approval', event: 'approved' }]]);
  });

  it('a signal sent before the wait is reached is stored unchecked and checked when consumed', async () => {
    const { id } = await service.start('au-approval', 7);
    expect(await service.signal(id, 'approved', 'early', { principal: 'mallory' })).to.deep.equal({ accepted: true });
    expect(TestSignalAuthorizer.calls).to.deep.equal([]);
    await r1.tick();
    expect((await eventsOf(id)).map((e) => e.State)).to.deep.equal(['rejected']);
  });

  it('a resend of a stored signal is a duplicate, also when the wait pending by then refuses its signer', async () => {
    TestSignalAuthorizer.decide = (_principal, permission) => permission === 'stage:one';
    const { id } = await service.start('au-stages', null);
    await r1.tick();
    expect(await service.signal(id, 'approved', 1, { principal: 'first', dedupKey: 'k' })).to.deep.equal({ accepted: true });
    await r1.tick();
    expect((await stepsOf(id)).map((s) => [s.Key, s.Status])).to.deep.equal([
      ['wait:approved#1', 'succeeded'],
      ['wait:approved#2', 'pending'],
    ]);
    expect(await service.signal(id, 'approved', 1, { principal: 'first', dedupKey: 'k' })).to.deep.equal({ accepted: false, reason: 'duplicate' });
    expect(await service.signal(id, 'approved', 1, { principal: 'first', dedupKey: 'other' })).to.deep.equal({ accepted: false, reason: 'forbidden' });
    expect((await eventsOf(id)).map((e) => [e.DedupKey, e.State])).to.deep.equal([['k', 'consumed']]);
  });

  it('an authorizer that fails at send time decides nothing: the signal is stored', async () => {
    const { id } = await service.start('au-approval', 7);
    await r1.tick();
    TestSignalAuthorizer.decide = () => {
      throw new Error('authz backend down');
    };
    expect(await service.signal(id, 'approved', 'go', { principal: 'boss' })).to.deep.equal({ accepted: true });
    expect((await eventsOf(id)).map((e) => e.State)).to.deep.equal(['pending']);
  });

  it('a pending wait without a permission takes the signal without asking', async () => {
    TestSignalAuthorizer.decide = () => {
      throw new Error('must not be asked');
    };
    const { id } = await service.start('au-plain', null);
    await r1.tick();
    expect(await service.signal(id, 'note', 'hello')).to.deep.equal({ accepted: true });
    expect(TestSignalAuthorizer.calls).to.deep.equal([]);
  });

  // inside the signal's own transaction an authorizer that awaits another caller's read never ends on SQLite
  it("asks outside a transaction of its own, and in a savepoint of the caller's", async () => {
    const { id } = await service.start('au-approval', 7);
    await r1.tick();
    const depths: (number | undefined)[] = [];
    const connection = await DI.resolve(WorkflowConnection);
    TestSignalAuthorizer.decide = () => {
      depths.push(connection.scoped.Transactions.Current?.depth);
      return false;
    };
    await service.signal(id, 'approved', 'a', { principal: 'mallory' });
    await connection.scoped.transaction(() => service.signal(id, 'approved', 'b', { principal: 'mallory' }));
    expect(depths).to.deep.equal([undefined, 1]);
  });
});
