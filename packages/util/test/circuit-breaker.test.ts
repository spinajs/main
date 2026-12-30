import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import * as sinon from 'sinon';
import { BrokenCircuitException, CircuitBreaker, ResiliencePipelineBuilder } from '../src/index.js';
import type { CircuitBreakerStrategyOptions } from '../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('CircuitBreaker', () => {
  let clock: sinon.SinonFakeTimers;
  let opened: number;

  const make = (options: Partial<CircuitBreakerStrategyOptions<unknown>> = {}): CircuitBreaker =>
    new CircuitBreaker({ ConsecutiveFailures: 3, BreakDuration: 1000, OnOpened: () => void opened++, ...options });

  const fail = async (breaker: CircuitBreaker, times = 1): Promise<void> => {
    for (let i = 0; i < times; i++) {
      await expect(breaker.execute(() => Promise.reject(new Error('down')))).to.be.rejectedWith('down');
    }
  };

  const refused = (breaker: CircuitBreaker) => expect(breaker.execute(() => Promise.resolve())).to.be.rejectedWith(BrokenCircuitException);

  beforeEach(() => {
    clock = sinon.useFakeTimers();
    opened = 0;
  });

  afterEach(() => {
    clock.restore();
  });

  it('opens after the given failures in a row; a success starts the count again', async () => {
    const breaker = make();
    await fail(breaker, 2);
    await breaker.execute(() => Promise.resolve());
    await fail(breaker, 2);
    expect(breaker.state).to.eq('Closed');

    await fail(breaker);
    expect(breaker.state).to.eq('Open');
    expect(opened).to.eq(1);
    await refused(breaker);
  });

  it('counts failures in a row however far apart they are, and whatever the ratio is', async () => {
    const breaker = make({ FailureRatio: 0.1, MinimumThroughput: 1, SamplingDuration: 10 });
    await fail(breaker, 2);
    clock.tick(60_000);
    expect(breaker.state).to.eq('Closed');
    await fail(breaker);
    expect(breaker.state).to.eq('Open');
  });

  it('guards calls of different result types with one state', async () => {
    const breaker = make();
    const text: string = await breaker.execute(() => Promise.resolve('a'));
    const size: number = await breaker.execute(() => Promise.resolve(1));
    expect([text, size]).to.deep.eq(['a', 1]);
  });

  it('lets one trial call through after the break, and closes when it succeeds', async () => {
    const breaker = make();
    await fail(breaker, 3);
    clock.tick(999);
    await refused(breaker);

    clock.tick(1);
    let finish!: (value: string) => void;
    const trial = breaker.execute(() => new Promise<string>((resolve) => (finish = resolve)));
    await clock.tickAsync(0);
    await refused(breaker);
    finish('up');
    expect(await trial).to.eq('up');
    expect(breaker.state).to.eq('Closed');
    await fail(breaker, 2);
    expect(breaker.state).to.eq('Closed');
  });

  it('stays open for another break when the trial call fails', async () => {
    const breaker = make();
    await fail(breaker, 3);
    clock.tick(1000);
    await fail(breaker);
    clock.tick(999);
    await refused(breaker);
    clock.tick(1);
    expect(await breaker.execute(() => Promise.resolve('up'))).to.eq('up');
  });

  it('lets the next call try after another break when the trial call never settles', async () => {
    const breaker = make();
    await fail(breaker, 3);
    clock.tick(1000);
    void breaker.execute(() => new Promise<never>(() => undefined));
    await clock.tickAsync(999);
    await refused(breaker);
    clock.tick(1);
    expect(await breaker.execute(() => Promise.resolve('up'))).to.eq('up');
    expect(breaker.state).to.eq('Closed');
  });

  it('counts failures in a row in a pipeline too', async () => {
    const pipeline = new ResiliencePipelineBuilder<string>().addCircuitBreaker({ ConsecutiveFailures: 2 }).build();
    const down = () => pipeline.execute(() => Promise.reject(new Error('down')));
    await expect(down()).to.be.rejectedWith('down');
    await expect(down()).to.be.rejectedWith('down');
    await expect(down()).to.be.rejectedWith(BrokenCircuitException);
  });
});
