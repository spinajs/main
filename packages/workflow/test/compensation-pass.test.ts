import 'mocha';
import { expect } from 'chai';
import { computeBackoff, NonRetryableError, type NormalizedRetry } from '@spinajs/durable';
import type { CompensationPass, RegisteredCompensation } from '../src/compensation-pass.js';
import { unitHash } from '../src/policy.js';
import { activation } from './support/activation.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { pick, seedInstance, seedStep, stepsOf, T0 } from './support/rows.js';

const COMPENSABLE = { compensate: true };

describe('CompensationPass', () => {
  let ran: string[];

  beforeEach(async () => {
    await bootTestEnv();
    await seedInstance('p1');
    ran = [];
  });
  afterEach(disposeTestEnv);

  /** Without a `run()`: the pass of a claimed instance whose journal the test seeded. */
  const pass = async (): Promise<CompensationPass> => (await activation('p1')).ctx.compensations;
  const undo = (name: string, order: number, over: Partial<RegisteredCompensation> = {}): RegisteredCompensation => ({
    key: `step:${name}#1`,
    id: order,
    name,
    order,
    retry: { attempts: 2, backoff: 'fixed', delayMs: 1000, maxDelayMs: 1000 },
    run: async () => {
      ran.push(name);
    },
    ...over,
  });
  const fails = (err: Error) => ({
    run: async () => {
      throw err;
    },
  });
  const signal = new AbortController().signal;

  it('names the compensable steps of the journal that nothing registered', async () => {
    await seedStep('p1', 1, 'step:pay#1', { Meta: { ...COMPENSABLE, order: 1 } });
    await seedStep('p1', 2, 'step:mail#1', { Meta: { order: 2 } });
    await seedStep('p1', 3, 'step:ship#1', { Meta: { ...COMPENSABLE, order: 3 } });
    const p = await pass();
    p.registered.push(undo('ship', 3));
    expect(p.missing()).to.deep.equal(['step:pay#1']);
    p.registered.push(undo('pay', 1));
    expect(p.missing()).to.deep.equal([]);
  });

  it('runs newest first, whatever the order of registration, and skips what the journal has', async () => {
    await seedStep('p1', 9, 'compensate:c#1', { Meta: { order: 4 } });
    const p = await pass();
    p.registered.push(undo('b', 2), undo('a', 1), undo('d', 4), undo('c', 3));
    expect(await p.run(signal)).to.deep.equal({ kind: 'done' });
    expect(ran).to.deep.equal(['d', 'b', 'a']);
    expect((await stepsOf('p1')).filter((s) => s.Status === 'succeeded').map((s) => s.Key)).to.have.members(['compensate:a#1', 'compensate:b#1', 'compensate:c#1', 'compensate:d#1']);
  });

  it('a failed compensation parks the pass for its backoff, and nothing older runs', async () => {
    const p = await pass();
    p.registered.push(undo('a', 1), undo('b', 2, fails(new Error('bank is down'))));
    expect(await p.run(signal)).to.deep.equal({ kind: 'park', wakeAt: T0 + 1000 });
    expect(ran).to.deep.equal([]);
    expect((await stepsOf('p1')).map((s) => pick(s, 'Key', 'Status', 'Attempt'))).to.deep.equal([{ Key: 'compensate:b#1', Status: 'retrying', Attempt: 1 }]);
    expect(await p.run(signal)).to.deep.equal({ kind: 'park', wakeAt: T0 + 1000 });
  });

  it('a compensation that may not be retried fails the pass', async () => {
    const p = await pass();
    p.registered.push(undo('a', 1), undo('b', 2, fails(new NonRetryableError('refused'))));
    const result = await p.run(signal);
    expect(result.kind === 'failed' && pick(result.error, 'message', 'step')).to.deep.equal({ message: 'refused', step: 'b' });
    expect(await p.run(signal)).to.deep.equal(result);
    expect(ran).to.deep.equal([]);
  });

  it('the backoff of a compensation is seeded with the instance, its own key and the attempt', async () => {
    const retry: NormalizedRetry = { attempts: 3, backoff: 'exponential', delayMs: 1000, maxDelayMs: 60_000 };
    const p = await pass();
    p.registered.push(undo('b', 2, { ...fails(new Error('bank is down')), retry }));
    expect(await p.run(signal)).to.deep.equal({ kind: 'park', wakeAt: T0 + computeBackoff(retry, 1, () => unitHash('p1:compensate:b#1:1')) });
  });

  it('refuses a durable call inside a compensation', async () => {
    const { ctx } = await activation('p1');
    ctx.compensations.registered.push(undo('b', 2, { run: () => ctx.step('inner', () => undefined) }));
    const result = await ctx.compensations.run(signal);
    expect(result.kind === 'failed' && result.error.name).to.equal('WorkflowNestingError');
  });

  it('an aborted pass starts nothing', async () => {
    const p = await pass();
    p.registered.push(undo('a', 1));
    expect(await p.run(AbortSignal.abort('shutdown'))).to.deep.equal({ kind: 'aborted' });
    expect([ran, await stepsOf('p1')]).to.deep.equal([[], []]);
  });
});
