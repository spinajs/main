import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { IOFail, InvalidArgument } from '@spinajs/exceptions';
import {
  ResiliencePipelineBuilder,
  PredicateBuilder,
  BackoffType,
  TimeoutRejectedException,
  BrokenCircuitException,
  IsolatedCircuitException,
  RateLimiterRejectedException,
  HedgingException,
  CircuitBreakerManualControl,
  TimeSpan,
  concurrencyLimiterStrategy,
} from '../src/index.js';

chai.use(chaiAsPromised);

/**
 * Runs `fn` while advancing sinon fake timers so that any pending timeouts
 * ( retry delays, breaker windows, hedging staggers ) resolve deterministically.
 */
async function withFakeTime<T>(clock: sinon.SinonFakeTimers, fn: () => PromiseLike<T>): Promise<T> {
  const p = Promise.resolve(fn());
  // drain microtasks + timers until the promise settles
  let settled = false;
  void p.then(
    () => (settled = true),
    () => (settled = true),
  );
  while (!settled) {
    await clock.tickAsync(50);
  }
  return p;
}

describe('resilience', () => {
  describe('retry', () => {
    it('succeeds without retry when action succeeds', async () => {
      const action = sinon.stub().resolves('ok');
      const pipeline = new ResiliencePipelineBuilder<string>().addRetry({ MaxRetryAttempts: 3 }).build();

      const res = await pipeline.execute(() => action());

      expect(res).to.eq('ok');
      expect(action.callCount).to.eq(1);
    });

    it('retries up to MaxRetryAttempts then rethrows', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const action = sinon.stub().rejects(new IOFail('boom'));
        const pipeline = new ResiliencePipelineBuilder<string>().addRetry({ MaxRetryAttempts: 2, Delay: 10 }).build();

        await withFakeTime(clock, () => expect(pipeline.execute(() => action())).to.be.rejectedWith('boom'));

        // 1 original + 2 retries
        expect(action.callCount).to.eq(3);
      } finally {
        clock.restore();
      }
    });

    it('recovers on a later attempt', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const action = sinon.stub();
        action.onCall(0).rejects(new IOFail('1'));
        action.onCall(1).rejects(new IOFail('2'));
        action.onCall(2).resolves('recovered');

        const pipeline = new ResiliencePipelineBuilder<string>().addRetry({ MaxRetryAttempts: 5, Delay: 10 }).build();

        const res = await withFakeTime(clock, () => pipeline.execute(() => action()));

        expect(res).to.eq('recovered');
        expect(action.callCount).to.eq(3);
      } finally {
        clock.restore();
      }
    });

    it('only handles configured errors', async () => {
      class OtherError extends Error {}
      const action = sinon.stub().rejects(new OtherError('nope'));
      const pipeline = new ResiliencePipelineBuilder<string>()
        .addRetry({ MaxRetryAttempts: 3, Delay: 1, ShouldHandle: new PredicateBuilder<string>().handle(IOFail) })
        .build();

      await expect(pipeline.execute(() => action())).to.be.rejectedWith('nope');
      // not handled -> no retry
      expect(action.callCount).to.eq(1);
    });

    it('can retry on a handled result value', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const action = sinon.stub();
        action.onCall(0).resolves(-1);
        action.onCall(1).resolves(42);

        const pipeline = new ResiliencePipelineBuilder<number>()
          .addRetry({ MaxRetryAttempts: 3, Delay: 5, ShouldHandle: new PredicateBuilder<number>().handleResult((r) => r < 0) })
          .build();

        const res = await withFakeTime(clock, () => pipeline.execute(() => action()));
        expect(res).to.eq(42);
        expect(action.callCount).to.eq(2);
      } finally {
        clock.restore();
      }
    });

    it('honors BackoffType.Exponential enum for growing delays', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const delays: number[] = [];
        const action = sinon.stub().rejects(new IOFail('x'));
        const pipeline = new ResiliencePipelineBuilder<string>()
          .addRetry({
            MaxRetryAttempts: 3,
            Delay: 100,
            BackoffType: BackoffType.Exponential,
            OnRetry: ({ RetryDelay }) => {
              delays.push(RetryDelay.totalMilliseconds);
            },
          })
          .build();

        await withFakeTime(clock, () => expect(pipeline.execute(() => action())).to.be.rejected);

        // exponential: 100, 200, 400
        expect(delays).to.deep.equal([100, 200, 400]);
      } finally {
        clock.restore();
      }
    });

    it('invokes OnRetry with attempt numbers', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const onRetry = sinon.stub().resolves();
        const action = sinon.stub().rejects(new IOFail('x'));
        const pipeline = new ResiliencePipelineBuilder<string>().addRetry({ MaxRetryAttempts: 2, Delay: 10, OnRetry: onRetry }).build();

        await withFakeTime(clock, () => expect(pipeline.execute(() => action())).to.be.rejected);

        expect(onRetry.callCount).to.eq(2);
        expect(onRetry.firstCall.args[0].AttemptNumber).to.eq(1);
        expect(onRetry.secondCall.args[0].AttemptNumber).to.eq(2);
      } finally {
        clock.restore();
      }
    });
  });

  describe('timeout', () => {
    it('rejects an empty Timeout when the strategy is added', () => {
      expect(() => new ResiliencePipelineBuilder<string>().addTimeout('')).to.throw(InvalidArgument);
    });

    it('passes through fast operations', async () => {
      const pipeline = new ResiliencePipelineBuilder<string>().addTimeout(TimeSpan.fromSeconds(1)).build();
      const res = await pipeline.execute(() => Promise.resolve('fast'));
      expect(res).to.eq('fast');
    });

    it('throws TimeoutRejectedException on slow operations', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const pipeline = new ResiliencePipelineBuilder<string>().addTimeout(100).build();
        await withFakeTime(clock, () =>
          expect(
            pipeline.execute(
              (ctx) =>
                new Promise<string>((resolve) => {
                  const t = setTimeout(() => resolve('slow'), 10_000);
                  ctx.Signal.addEventListener('abort', () => clearTimeout(t));
                }),
            ),
          ).to.be.rejectedWith(TimeoutRejectedException),
        );
      } finally {
        clock.restore();
      }
    });

    for (const [kind, hook] of [
      ['throws', () => { throw new IOFail('hook failed'); }],
      ['rejects', () => Promise.reject(new IOFail('hook failed'))],
    ] as [string, () => Promise<void>][]) {
      it(`rejects with the error of an OnTimeout that ${kind}`, async () => {
        const pipeline = new ResiliencePipelineBuilder<string>().addTimeout({ Timeout: 5, OnTimeout: hook }).build();
        await expect(pipeline.execute(() => new Promise<string>(() => undefined))).to.be.rejectedWith(IOFail, 'hook failed');
      });
    }

    it('aborts the context signal on timeout', async () => {
      const clock = sinon.useFakeTimers();
      try {
        let aborted = false;
        const pipeline = new ResiliencePipelineBuilder<string>().addTimeout(100).build();
        await withFakeTime(clock, () =>
          expect(
            pipeline.execute(
              (ctx) =>
                new Promise<string>(() => {
                  // never resolves on its own - only observes the abort flag
                  ctx.Signal.addEventListener('abort', () => {
                    aborted = true;
                  });
                }),
            ),
          ).to.be.rejectedWith(TimeoutRejectedException),
        );
        expect(aborted).to.be.true;
      } finally {
        clock.restore();
      }
    });
  });

  describe('fallback', () => {
    it('returns fallback value on handled error', async () => {
      const pipeline = new ResiliencePipelineBuilder<string>()
        .addFallback({ FallbackAction: () => Promise.resolve('fallback') })
        .build();

      const res = await pipeline.execute(() => Promise.reject(new IOFail('fail')));
      expect(res).to.eq('fallback');
    });

    it('does not trigger when unhandled', async () => {
      class OtherError extends Error {}
      const pipeline = new ResiliencePipelineBuilder<string>()
        .addFallback({ ShouldHandle: new PredicateBuilder<string>().handle(IOFail), FallbackAction: () => Promise.resolve('fallback') })
        .build();

      await expect(pipeline.execute(() => Promise.reject(new OtherError('other')))).to.be.rejectedWith('other');
    });
  });

  describe('circuit breaker', () => {
    it('opens after failure threshold and rejects fast', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const action = sinon.stub().rejects(new IOFail('down'));
        const pipeline = new ResiliencePipelineBuilder<string>()
          .addCircuitBreaker({ FailureRatio: 0.5, MinimumThroughput: 2, SamplingDuration: TimeSpan.fromSeconds(10), BreakDuration: TimeSpan.fromSeconds(1) })
          .build();

        await expect(pipeline.execute(() => action())).to.be.rejectedWith('down');
        await expect(pipeline.execute(() => action())).to.be.rejectedWith('down');
        // circuit should now be open -> fast reject without calling action again
        await expect(pipeline.execute(() => action())).to.be.rejectedWith(BrokenCircuitException);

        expect(action.callCount).to.eq(2);

        // after break duration, half-open allows a trial
        await clock.tickAsync(1100);
        action.resetHistory();
        action.resolves('up');
        const res = await pipeline.execute(() => action());
        expect(res).to.eq('up');
        expect(action.callCount).to.eq(1);
      } finally {
        clock.restore();
      }
    });

    it('a call finishing after the circuit opened does not open it again', async () => {
      let opened = 0;
      const pipeline = new ResiliencePipelineBuilder<string>()
        .addCircuitBreaker({ FailureRatio: 0.5, MinimumThroughput: 2, OnOpened: () => void opened++ })
        .build();

      await Promise.allSettled([1, 2, 3, 4].map(() => pipeline.execute(() => Promise.reject(new IOFail('down')))));
      expect(opened).to.eq(1);
    });

    it('lets the next call try again when ShouldHandle throws for the trial call', async () => {
      const clock = sinon.useFakeTimers();
      try {
        let broken = false;
        const pipeline = new ResiliencePipelineBuilder<string>()
          .addCircuitBreaker({
            MinimumThroughput: 1,
            BreakDuration: 1000,
            ShouldHandle: (o) => {
              if (broken) throw new Error('broken rule');
              return o.Error !== undefined;
            },
          })
          .build();

        await expect(pipeline.execute(() => Promise.reject(new IOFail('down')))).to.be.rejectedWith('down');
        await clock.tickAsync(1000);

        broken = true;
        await expect(pipeline.execute(() => Promise.resolve('up'))).to.be.rejectedWith('broken rule');

        broken = false;
        expect(await pipeline.execute(() => Promise.resolve('up'))).to.eq('up');
      } finally {
        clock.restore();
      }
    });

    it('manual isolate rejects with IsolatedCircuitException', async () => {
      const control = new CircuitBreakerManualControl();
      const pipeline = new ResiliencePipelineBuilder<string>().addCircuitBreaker({ ManualControl: control }).build();

      control.isolate();
      await expect(pipeline.execute(() => Promise.resolve('x'))).to.be.rejectedWith(IsolatedCircuitException);

      control.reset();
      const res = await pipeline.execute(() => Promise.resolve('x'));
      expect(res).to.eq('x');
    });
  });

  describe('concurrency limiter', () => {
    it('rejects when over the permit limit with empty queue', async () => {
      const pipeline = new ResiliencePipelineBuilder<string>().addConcurrencyLimiter({ PermitLimit: 1, QueueLimit: 0 }).build();

      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));

      const first = pipeline.execute(() => gate.then(() => 'first'));
      const second = pipeline.execute(() => Promise.resolve('second'));

      await expect(second).to.be.rejectedWith(RateLimiterRejectedException);

      release();
      expect(await first).to.eq('first');
    });

    it('queues when capacity allows', async () => {
      const pipeline = new ResiliencePipelineBuilder<string>().addConcurrencyLimiter({ PermitLimit: 1, QueueLimit: 1 }).build();

      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));

      const first = pipeline.execute(() => gate.then(() => 'first'));
      const second = pipeline.execute(() => Promise.resolve('second'));

      release();
      expect(await first).to.eq('first');
      expect(await second).to.eq('second');
    });
  });

  describe('hedging', () => {
    it('returns the first successful attempt', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const action = sinon.stub();
        // first attempt slow, hedged attempt fast
        action.onCall(0).callsFake(() => new Promise((resolve) => setTimeout(() => resolve('slow'), 10_000)));
        action.onCall(1).resolves('fast');

        const pipeline = new ResiliencePipelineBuilder<string>().addHedging({ MaxHedgedAttempts: 1, Delay: 100 }).build();

        const res = await withFakeTime(clock, () => pipeline.execute(() => action()));
        expect(res).to.eq('fast');
      } finally {
        clock.restore();
      }
    });

    it('hedges immediately on handled failure', async () => {
      const action = sinon.stub();
      action.onCall(0).rejects(new IOFail('first failed'));
      action.onCall(1).resolves('second ok');

      const pipeline = new ResiliencePipelineBuilder<string>().addHedging({ MaxHedgedAttempts: 1, Delay: 10_000 }).build();

      const res = await pipeline.execute(() => action());
      expect(res).to.eq('second ok');
      expect(action.callCount).to.eq(2);
    });

    it('rejects with an error the ShouldHandle rule does not match', async () => {
      const action = sinon.stub().rejects(new IOFail('not matched'));
      const pipeline = new ResiliencePipelineBuilder<string>()
        .addHedging({ ShouldHandle: new PredicateBuilder<string>().handleResultValue('retry me'), Delay: 10_000 })
        .build();

      await expect(pipeline.execute(() => action())).to.be.rejectedWith(IOFail, 'not matched');
      expect(action.callCount).to.eq(1);
    });
  });

  describe('pipeline composition', () => {
    it('retry wraps timeout (each attempt is time-bounded)', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const action = sinon.stub();
        action.onCall(0).callsFake(
          (ctx: { Signal: AbortSignal }) =>
            new Promise((resolve) => {
              const t = setTimeout(() => resolve('slow'), 10_000);
              ctx.Signal.addEventListener('abort', () => clearTimeout(t));
            }),
        );
        action.onCall(1).resolves('quick');

        const pipeline = new ResiliencePipelineBuilder<string>()
          .addRetry({ MaxRetryAttempts: 2, Delay: 10 })
          .addTimeout(100)
          .build();

        const res = await withFakeTime(clock, () => pipeline.execute((ctx) => action(ctx)));
        expect(res).to.eq('quick');
        expect(action.callCount).to.eq(2);
      } finally {
        clock.restore();
      }
    });
  });
});

describe('resilience - edge cases', () => {
  describe('retry', () => {
    it('clamps exponential backoff to MaxDelay', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const delays: number[] = [];
        const action = sinon.stub().rejects(new IOFail('x'));
        const pipeline = new ResiliencePipelineBuilder<string>()
          .addRetry({
            MaxRetryAttempts: 3,
            Delay: 100,
            BackoffType: BackoffType.Exponential,
            MaxDelay: 250,
            OnRetry: ({ RetryDelay }) => void delays.push(RetryDelay.totalMilliseconds),
          })
          .build();

        await withFakeTime(clock, () => expect(pipeline.execute(() => action())).to.be.rejected);

        // exponential 100, 200, 400 -> clamped to 100, 200, 250
        expect(delays).to.deep.equal([100, 200, 250]);
      } finally {
        clock.restore();
      }
    });

    it('stops retrying with a zero delay once the signal aborts', async () => {
      const controller = new AbortController();
      let calls = 0;
      const pipeline = new ResiliencePipelineBuilder<string>().addRetry({ MaxRetryAttempts: 5, Delay: 0 }).build();
      const run = pipeline.execute(
        () => {
          calls++;
          controller.abort();
          return Promise.reject(new IOFail('boom'));
        },
        { Signal: controller.signal },
      );
      await expect(run).to.be.rejected;
      expect(calls).to.eq(1);
    });

    it('treats a thrown undefined as a failure', async () => {
      const pipeline = new ResiliencePipelineBuilder<string>().addRetry({ MaxRetryAttempts: 1, Delay: 0 }).build();
      await expect(pipeline.execute(() => Promise.reject(undefined))).to.be.rejectedWith('Operation threw undefined');
    });

    it('DelayGenerator overrides the computed backoff', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const delays: number[] = [];
        const action = sinon.stub().rejects(new IOFail('x'));
        const pipeline = new ResiliencePipelineBuilder<string>()
          .addRetry({
            MaxRetryAttempts: 2,
            Delay: 999,
            DelayGenerator: ({ AttemptNumber }) => AttemptNumber * 5,
            OnRetry: ({ RetryDelay }) => void delays.push(RetryDelay.totalMilliseconds),
          })
          .build();

        await withFakeTime(clock, () => expect(pipeline.execute(() => action())).to.be.rejected);
        expect(delays).to.deep.equal([5, 10]);
      } finally {
        clock.restore();
      }
    });
  });

  describe('hedging', () => {
    it('rethrows the underlying error when every attempt fails', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const action = sinon.stub().rejects(new IOFail('all failed'));
        const pipeline = new ResiliencePipelineBuilder<string>().addHedging({ MaxHedgedAttempts: 2, Delay: 50 }).build();

        await withFakeTime(clock, () => expect(pipeline.execute(() => action())).to.be.rejectedWith('all failed'));
        // 1 original + 2 hedged
        expect(action.callCount).to.eq(3);
      } finally {
        clock.restore();
      }
    });

    it('treats a thrown undefined as a failure', async () => {
      const pipeline = new ResiliencePipelineBuilder<string>().addHedging({ MaxHedgedAttempts: 1, Delay: 0 }).build();
      await expect(pipeline.execute(() => Promise.reject(undefined))).to.be.rejectedWith('Operation threw undefined');
    });

    it('HedgingException is an Error subtype', () => {
      expect(new HedgingException('x')).to.be.instanceOf(Error);
    });
  });

  describe('concurrency limiter', () => {
    it('rejects when the queue is full', async () => {
      // permit 1, queue 1: 1 running + 1 queued is fine, the 3rd is rejected
      const pipeline = new ResiliencePipelineBuilder<string>().addConcurrencyLimiter({ PermitLimit: 1, QueueLimit: 1 }).build();

      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));

      const first = pipeline.execute(() => gate.then(() => 'first')); // occupies the permit
      const second = pipeline.execute(() => Promise.resolve('second')); // queued
      const third = pipeline.execute(() => Promise.resolve('third')); // queue full -> reject

      await expect(third).to.be.rejectedWith(RateLimiterRejectedException);

      release();
      expect(await first).to.eq('first');
      expect(await second).to.eq('second');
    });

    it('accepts a bare number as the permit limit', async () => {
      const pipeline = new ResiliencePipelineBuilder<string>().addConcurrencyLimiter(2).build();
      expect(await pipeline.execute(() => Promise.resolve('ok'))).to.eq('ok');
    });

    it('counts active, queued, peak and runs', async () => {
      const limiter = concurrencyLimiterStrategy<string>({ PermitLimit: 2, QueueLimit: Infinity });
      const pipeline = new ResiliencePipelineBuilder<string>().addStrategy(limiter).build();
      const gates: (() => void)[] = [];
      const runs = [1, 2, 3, 4, 5].map((i) => pipeline.execute(() => new Promise<string>((r) => gates.push(() => r(`r${i}`)))));
      await Promise.resolve();
      await Promise.resolve();

      expect(limiter.stats.active).to.eq(2);
      expect(limiter.stats.queued).to.eq(3);
      expect(limiter.stats.runs).to.eq(2);

      while (gates.length || limiter.stats.active) {
        gates.shift()?.();
        await new Promise((r) => setImmediate(r));
      }
      expect(await Promise.all(runs)).to.deep.eq(['r1', 'r2', 'r3', 'r4', 'r5']);
      expect(limiter.stats.peak).to.eq(2);
      expect(limiter.stats.runs).to.eq(5);
      expect(limiter.stats.active).to.eq(0);
      expect(limiter.stats.queued).to.eq(0);
    });

    it('does not count a rejected execution as a run', async () => {
      const limiter = concurrencyLimiterStrategy<string>({ PermitLimit: 1 });
      const pipeline = new ResiliencePipelineBuilder<string>().addStrategy(limiter).build();
      let release!: () => void;
      const first = pipeline.execute(() => new Promise<string>((r) => (release = () => r('ok'))));
      await expect(pipeline.execute(() => Promise.resolve('x'))).to.be.rejectedWith(RateLimiterRejectedException);
      release();
      await first;
      expect(limiter.stats.runs).to.eq(1);
      expect(limiter.stats.peak).to.eq(1);
    });

    it('hands a released permit to the waiter, not to a newcomer of the same microtask turn', async () => {
      const limiter = concurrencyLimiterStrategy<void>({ PermitLimit: 1, QueueLimit: 2 });
      const pipeline = new ResiliencePipelineBuilder<void>().addStrategy(limiter).build();
      const started: string[] = [];
      let release!: () => void;
      const run = (name: string, wait?: Promise<void>) =>
        pipeline.execute(async () => {
          started.push(name);
          await wait;
        });

      const first = [run('a', new Promise<void>((r) => (release = r))), run('b')];
      release();
      const newcomer = new Promise<void>((resolve, reject) => queueMicrotask(() => run('c').then(resolve, reject)));
      await Promise.all([...first, newcomer]);

      expect(started).to.deep.eq(['a', 'b', 'c']);
      expect(limiter.stats.peak).to.eq(1);
    });

    it('frees the permit of a failed execution', async () => {
      const limiter = concurrencyLimiterStrategy<string>({ PermitLimit: 1, QueueLimit: 1 });
      const pipeline = new ResiliencePipelineBuilder<string>().addStrategy(limiter).build();
      const failed = pipeline.execute(() => Promise.reject(new Error('boom')));
      const next = pipeline.execute(() => Promise.resolve('ok'));

      await expect(failed).to.be.rejectedWith('boom');
      expect(await next).to.eq('ok');
      expect(limiter.stats.active).to.eq(0);
    });

    it('drops only the aborted execution from the queue', async () => {
      const limiter = concurrencyLimiterStrategy<string>({ PermitLimit: 1, QueueLimit: 3 });
      const pipeline = new ResiliencePipelineBuilder<string>().addStrategy(limiter).build();
      const release: Record<string, () => void> = {};
      const start = (name: string, signal?: AbortSignal) => pipeline.execute(() => new Promise<string>((r) => (release[name] = () => r(name))), { Signal: signal });
      const [granted, waiting] = [new AbortController(), new AbortController()];

      const a = start('a');
      const b = start('b', granted.signal);
      const c = start('c', waiting.signal);
      const d = start('d');
      waiting.abort(new Error('c gave up'));
      await expect(c).to.be.rejectedWith('c gave up');
      expect(limiter.stats.queued).to.eq(2);

      release.a();
      expect(await a).to.eq('a');
      granted.abort();
      expect(limiter.stats.queued).to.eq(1);

      release.b();
      expect(await b).to.eq('b');
      release.d();
      expect(await d).to.eq('d');
      expect(limiter.stats).to.include({ active: 0, queued: 0, runs: 3 });
    });
  });

  describe('fallback', () => {
    it('awaits an async FallbackAction', async () => {
      const pipeline = new ResiliencePipelineBuilder<string>()
        .addFallback({ FallbackAction: async () => 'recovered' })
        .build();

      const res = await pipeline.execute(() => Promise.reject(new IOFail('boom')));
      expect(res).to.eq('recovered');
    });
  });

  describe('PredicateBuilder', () => {
    it('handleError matches by predicate', async () => {
      const p = new PredicateBuilder<number>().handleError((e) => e instanceof IOFail).build();
      expect(await p({ Error: new IOFail('x') })).to.be.true;
      expect(await p({ Error: new Error('other') })).to.be.false;
      expect(await p({ Result: 1 })).to.be.false;
    });

    it('handleResultValue matches a specific value', async () => {
      const p = new PredicateBuilder<number>().handleResultValue(-1).build();
      expect(await p({ Result: -1 })).to.be.true;
      expect(await p({ Result: 5 })).to.be.false;
    });

    it('handle narrows by error type and optional predicate', async () => {
      const p = new PredicateBuilder<number>().handle(IOFail, (e) => e.message === 'match').build();
      expect(await p({ Error: new IOFail('match') })).to.be.true;
      expect(await p({ Error: new IOFail('nope') })).to.be.false;
    });

    it('empty builder handles any error (Polly default)', async () => {
      const p = new PredicateBuilder<number>().build();
      expect(await p({ Error: new Error('any') })).to.be.true;
      expect(await p({ Result: 1 })).to.be.false;
    });
  });
});
