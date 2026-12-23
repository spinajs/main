# Call an unreliable service with retries, timeouts and a circuit breaker

An HTTP API you depend on times out now and then, answers 503 under load, and is sometimes down for minutes. Wrap the call in one resilience pipeline: each attempt gets its own timeout, transient failures are retried with backoff, a circuit breaker stops calling a dependency that keeps failing, and a fallback serves the last good answer meanwhile.

## When to use

- A call to another service, a payment provider or a cloud API fails intermittently.
- One slow dependency must not hold your request handlers for minutes.
- You prefer a stale answer over an error while the dependency is down.

## What you need

- Packages: `@spinajs/util`

## Steps

1. Decide which failures are transient. Here: HTTP 429 and 5xx, network errors (`fetch` throws `TypeError`) and per-attempt timeouts. A 404 is not retried.
2. Build the pipeline once, at module level, outermost strategy first: fallback, circuit breaker, retry, timeout.
3. In the callback, pass `ctx.Signal` to `fetch`, so a timed-out attempt is aborted instead of left running.
4. Pass `OperationKey` for logs and, when the caller has an overall budget, its own `Signal`.

```ts sample
import {
  BackoffType,
  BrokenCircuitException,
  CircuitBreakerManualControl,
  Outcome,
  PredicateBuilder,
  ResiliencePipelineBuilder,
  TimeSpan,
  TimeoutRejectedException,
  loggableEndpoint,
  loggableReason,
} from '@spinajs/util';

type Rates = { base: string; rates: Record<string, number>; stale: boolean };

class UpstreamError extends Error {
  constructor(public readonly status: number) {
    super(`upstream answered ${status}`);
  }
}

const endpoint = process.env.RATES_URL ?? 'https://rates.example.com/latest';
let lastGood: Rates | undefined;

const isTransient = new PredicateBuilder<Rates>()
  .handle(UpstreamError, (e) => e.status === 429 || e.status >= 500)
  .handle(TimeoutRejectedException)
  .handle(TypeError)
  .build();

export const ratesCircuit = new CircuitBreakerManualControl();

const ratesPipeline = new ResiliencePipelineBuilder<Rates>()
  .addFallback({
    ShouldHandle: async (outcome: Outcome<Rates>) => outcome.Error instanceof BrokenCircuitException || (await isTransient(outcome)),
    FallbackAction: () => {
      if (!lastGood) throw new Error('No exchange rates loaded yet');
      return { ...lastGood, stale: true };
    },
    OnFallback: ({ Outcome }) => console.warn(`rates: serving the cached copy, ${loggableReason(Outcome.Error, endpoint)}`),
  })
  .addCircuitBreaker({
    ShouldHandle: isTransient,
    FailureRatio: 0.5,
    MinimumThroughput: 10,
    SamplingDuration: TimeSpan.fromMinutes(1),
    BreakDuration: TimeSpan.fromSeconds(30),
    ManualControl: ratesCircuit,
    OnOpened: ({ BreakDuration }) => console.error(`rates: ${loggableEndpoint(endpoint)} is failing, circuit open for ${BreakDuration.toString()}`),
    OnClosed: () => console.info('rates: circuit closed'),
  })
  .addRetry({
    ShouldHandle: isTransient,
    MaxRetryAttempts: 3,
    Delay: TimeSpan.fromMilliseconds(200),
    BackoffType: BackoffType.Exponential,
    UseJitter: true,
    MaxDelay: TimeSpan.fromSeconds(2),
    OnRetry: ({ AttemptNumber, RetryDelay }) => console.warn(`rates: retry ${AttemptNumber} in ${RetryDelay.totalMilliseconds} ms`),
  })
  .addTimeout(TimeSpan.fromSeconds(2))
  .build();

export async function getRates(signal?: AbortSignal): Promise<Rates> {
  return ratesPipeline.execute(
    async (ctx) => {
      const res = await fetch(endpoint, { signal: ctx.Signal });
      if (!res.ok) throw new UpstreamError(res.status);
      const body = (await res.json()) as Omit<Rates, 'stale'>;
      lastGood = { ...body, stale: false };
      return lastGood;
    },
    { OperationKey: 'rates.latest', Signal: signal },
  );
}

// The whole call, retries included, gives up after 10 s.
getRates(AbortSignal.timeout(10_000)).then((r) => console.log(r.base, r.stale), (err) => console.error(loggableReason(err, endpoint)));
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Fallback
  participant Breaker as Circuit breaker
  participant Retry
  participant Timeout
  participant Api as fetch
  App->>Fallback: execute(callback)
  Fallback->>Breaker: next
  Breaker->>Retry: next (circuit closed)
  Retry->>Timeout: attempt 1
  Timeout->>Api: ctx.Signal
  Timeout-->>Retry: TimeoutRejectedException (Signal aborted)
  Retry->>Retry: wait 200 ms with jitter
  Retry->>Timeout: attempt 2
  Api-->>Retry: 503 as UpstreamError
  Retry-->>Breaker: last error after 3 retries
  Breaker-->>Fallback: error, counted as a failure
  Fallback-->>App: last good rates, stale true
```

- `execute` wraps the callback in the strategies from the last added to the first, so the first added (fallback) sees the final outcome and the last added (timeout) bounds each attempt.
- The timeout aborts the attempt's `ctx.Signal` with `TimeoutRejectedException`; `fetch` stops, and retry sees that exception.
- Retry waits `Delay × 2^(n-1)` before retry `n`, times a random factor in `[0.5, 1.5)` with `UseJitter`, capped by `MaxDelay`. A delay ends early when the caller's signal aborts.
- The breaker counts one sample per `execute`, after retries. Once 10 samples in the last minute are at least 50% failures, it opens and every call fails at once with `BrokenCircuitException` for 30 s. Then one trial call is let through: success closes it, failure opens it again.
- `ratesCircuit.isolate()` rejects every call until `ratesCircuit.reset()`, for a maintenance window or an admin switch.
- Without `ShouldHandle`, a strategy handles every error and no result. The predicates above keep a 404 or a bug in your parsing from being retried or counted.

Every option and default is listed in [Resilience pipeline](../07-resilience-pipeline.md#configuration).

## Variations

- **Retry a result, not an error.** A client that returns the response instead of throwing can mark it with `new PredicateBuilder<Response>().handleResult((r) => r.status === 503)`.
- **Honour `Retry-After`.** `DelayGenerator` replaces the computed delay when it returns a value; see the [custom predicate example](../07-resilience-pipeline.md#shouldhandle-a-custom-predicate).
- **Bound parallel calls.** `addConcurrencyLimiter({ PermitLimit: 10, QueueLimit: 50 })` as the first strategy keeps a burst of requests from opening 500 connections; see [Process many items without overloading a dependency](03-bounded-concurrency.md).
- **Cut tail latency.** `addHedging({ MaxHedgedAttempts: 1, Delay: 150 })` starts a second attempt when the first is slow and takes whichever answers first; see [Hedging](../07-resilience-pipeline.md#hedging).
- **One pipeline for many classes.** Register the built pipeline in DI as a value, so every consumer shares one breaker; see [Share one pipeline through DI](../08-custom-resilience-strategies.md#share-one-pipeline-through-di).
- **Your own strategy.** A strategy is `(next) => (ctx) => Promise<T>`; add it with `addStrategy`. See [Custom resilience strategies](../08-custom-resilience-strategies.md).

## Pitfalls

- **A pipeline built per call** resets the breaker and the limiter on every request, so the breaker never opens. Build it once and keep it.
- **Not passing `ctx.Signal`.** The timeout then only stops waiting: the request keeps a connection and a socket until it ends by itself.
- **Timeout outside retry.** `addTimeout` before `addRetry` gives all attempts and their delays one shared deadline. Use that order only for a total budget, or pass the caller's `Signal` as above.
- **The default `MinimumThroughput` is 100** samples in 30 s. A dependency called a few times a minute never trips it; set it to what your traffic reaches.
- **Hooks run inline.** A slow `OnRetry` or `OnOpened` delays the call that triggered it. Log, do not call other services there. An `OnTimeout` hook runs in the timer and must not throw.
- **Logging the endpoint as configured** prints its password or API key. Use `loggableEndpoint` and `loggableReason`, as above.

## See also

- [Resilience pipeline](../07-resilience-pipeline.md)
- [Custom resilience strategies](../08-custom-resilience-strategies.md)
- [TimeSpan](../05-timespan.md)
- [Endpoints in logs](../16-endpoints-in-logs.md)
