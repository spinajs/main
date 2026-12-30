import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { FaultInjector } from '@spinajs/durable';
import { InvalidOperation } from '@spinajs/exceptions';
import type { WorkflowAborted } from '../src/errors.js';
import type { JournalWriter, Op, Save } from '../src/journal-writer.js';
import { activation, type Harness } from './support/activation.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { TestCrash, TestFaults } from './support/faults.js';
import { rejects, seedInstance, stepsOf, T0, takeOver } from './support/rows.js';

const done: Save = { status: 'succeeded', attempt: 1, startedAt: T0, finished: true };
const op = (name: string, over: Partial<Op> = {}): Op => ({ kind: 'step', name, key: `step:${name}#1`, seq: 1, after: 0, ...over });

describe('JournalWriter', () => {
  let h: Harness;
  let writer: JournalWriter;
  let told: string[];

  beforeEach(async () => {
    TestFaults.reset();
    await bootTestEnv({ register: () => DI.register(TestFaults).as(FaultInjector) });
    await seedInstance('w1');
    told = [];
    h = await activation('w1', {
      onLeaseLost: () => told.push('lease-lost'),
      onCrash: () => told.push('crashed'),
      onJournalFailed: () => told.push('journal-failed'),
    });
    writer = h.ctx.writer;
  });
  afterEach(async () => {
    TestFaults.reset();
    await disposeTestEnv();
  });

  const reason = async (p: Promise<unknown>): Promise<unknown> => ((await rejects(p)) as WorkflowAborted).reason;
  const keys = async (): Promise<string[]> => (await stepsOf('w1')).map((s) => s.Key);

  it('writes queued rows in call order and numbers the final ones', async () => {
    const [a, b, c] = [op('a'), op('b', { seq: 2 }), op('c', { seq: 3 })];
    await Promise.all([writer.record(a, done), writer.record(b, { ...done, status: 'pending', finished: false }), writer.record(c, done)]);
    expect(await keys()).to.deep.equal(['step:a#1', 'step:b#1', 'step:c#1']);
    expect([a.order, b.order, c.order]).to.deep.equal([1, undefined, 2]);
  });

  it('refuses to journal a row without Meta.after', async () => {
    expect(await rejects(writer.saveStep(op('x', { after: Number.NaN }), done))).to.be.instanceOf(InvalidOperation);
    expect(await keys()).to.deep.equal([]);
  });

  it('journals nothing when the claim under the fence is refused', async () => {
    expect(await writer.record(op('a'), done, () => Promise.resolve(false))).to.equal(null);
    expect(await keys()).to.deep.equal([]);
  });

  it('a sealed journal takes compensations only', async () => {
    writer.seal();
    await rejects(writer.record(op('late'), done));
    await writer.record(op('pay', { kind: 'compensate', key: 'compensate:pay#1' }), done);
    expect(await keys()).to.deep.equal(['compensate:pay#1']);
  });

  it('a write that failed is reported once and refuses every later one', async () => {
    TestFaults.failure = (point) => (point === 'workflow.before-journal' ? new Error('disk full') : undefined);
    const first = reason(writer.record(op('a'), done));
    const second = reason(writer.record(op('b', { seq: 2 }), done));
    expect([await first, await second]).to.deep.equal(['journal-failed', 'journal-failed']);
    TestFaults.reset();
    expect(await reason(writer.record(op('c', { seq: 3 }), done))).to.equal('journal-failed');
    expect([told, await keys()]).to.deep.equal([['journal-failed'], []]);
  });

  it('after a crash nothing commits, and the first crash is kept', async () => {
    const crash = new TestCrash('elsewhere');
    writer.crash(crash);
    writer.crash(new TestCrash('later'));
    expect(await reason(writer.record(op('a'), done))).to.equal('crashed');
    expect([writer.crashError, told, await keys()]).to.deep.equal([crash, ['crashed'], []]);
  });

  it('a crash elsewhere on the replica lets no later write commit', async () => {
    h.abort.abort('crashed');
    expect(await reason(writer.record(op('a'), done))).to.equal('crashed');
    expect([writer.crashError, told, await keys()]).to.deep.equal([undefined, [], []]);
  });

  it('a write after a takeover is discarded and reports the lost lease', async () => {
    await takeOver('w1');
    expect(await reason(writer.record(op('a'), done))).to.equal('lease-lost');
    expect([told, await keys()]).to.deep.equal([['lease-lost'], []]);
  });
});
