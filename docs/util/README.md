# `@spinajs/util`

Small building blocks for Node.js code: argument checks, assertions, a `TimeSpan`, retries and circuit breakers, throttling, caches, crypto, and helpers for arrays, JSON, strings and functions. You build its classes with `new`, without a container.

## Install

```sh
npm install @spinajs/util
```

## Features

### Validation

| Feature | What it does |
| --- | --- |
| [Argument validation](01-argument-validation.md) | Check and convert one value with a list of checks: options, environment, request input |
| [Custom argument checks](02-custom-argument-checks.md) | Write your own check that validates, converts or narrows a value |
| [Assertions](03-assertions.md) | Throw when a value is missing or of the wrong type; the compiler then knows its type |

### Async and resilience

| Feature | What it does |
| --- | --- |
| [Async combinators](04-async-combinators.md) | Compose async steps: in order, in parallel, in batches, with branches and error handlers |
| [Async helpers, caches and graphs](14-async-helpers-caches-and-graphs.md) | Load once, share calls in flight, lock per key, cache with a time limit, find cycles |
| [Process helpers](06-process-helpers.md) | Wait with a timeout, shut down gracefully, read typed environment variables |
| [Resilience pipeline](07-resilience-pipeline.md) | Retry, timeout, fallback, circuit breaker, hedging and a concurrency limit for any call |
| [Custom resilience strategies](08-custom-resilience-strategies.md) | Add your own strategy, hook into the built-in ones, share one pipeline through DI |
| [Keyed backoff](09-keyed-backoff.md) | Make repeated attempts per account, IP or token wait longer, in the memory of one process |
| [Throttle](10-throttle.md) | Slow down logins and similar flows by account and IP together, and forgive on success |
| [Custom throttle stores](11-custom-throttle-stores.md) | Write a store that shares throttle rows between app instances, for example in Redis or SQL |

### Data

| Feature | What it does |
| --- | --- |
| [TimeSpan](05-timespan.md) | An immutable duration: parse, add, compare, convert to and from `Date` and Luxon |
| [Collections, objects and JSON](12-collections-objects-and-json.md) | Group, chunk, merge, compare and freeze data; JSON that keeps `Map`, `Set` and `Date` |
| [Strings, functions and type guards](13-strings-functions-and-type-guards.md) | Trim, escape and quote text, run a function once, read typed fields from untyped data |

### Platform

| Feature | What it does |
| --- | --- |
| [Crypto helpers](14-crypto.md) | Hashes, random tokens, constant-time comparison, strict encodings, signed webhooks |
| [HTTP and network helpers](17-http-and-network-helpers.md) | Read `Retry-After`, decide what to retry, cap a response body, match CIDR ranges |
| [Endpoints in logs](16-endpoints-in-logs.md) | Log a server address without its credentials; refuse a host with a URL, port or password |
| [Compile cache](15-compile-cache.md) | Start faster: reuse compiled modules through Node's cache in a per-user folder |
| [System tasks](18-system-tasks.md) | State why a schedule, CLI command or queue job runs as `SYSTEM`, without a user |
| [Recipes](recipes/README.md) | Step-by-step guides, from settings checked at startup to login throttling and shutdown |

## Quick start

Validate a port from the environment, then call a flaky service with a per-attempt timeout and exponential retries.

```ts sample
import { BackoffType, ResiliencePipelineBuilder, TimeSpan, _between, _check_arg, _is_string, _to_int } from '@spinajs/util';

const port: number = _check_arg(_is_string(), _to_int(), _between(1, 65535))(process.env.PORT ?? '8080', 'PORT');

const pipeline = new ResiliencePipelineBuilder<string>()
  .addRetry({ MaxRetryAttempts: 3, Delay: TimeSpan.fromMilliseconds(200), BackoffType: BackoffType.Exponential, UseJitter: true })
  .addTimeout(TimeSpan.fromSeconds(2))
  .build();

async function checkHealth(): Promise<string> {
  return pipeline.execute(async (ctx) => {
    const res = await fetch(`http://localhost:${port}/health`, { signal: ctx.Signal });
    return res.text();
  });
}

checkHealth().then(console.log, console.error);
```

## Not in this package

It does not depend on `@spinajs/di`, registers nothing in a container and reads no configuration files. To share an instance, register it in DI yourself; see [Share one pipeline through DI](08-custom-resilience-strategies.md#share-one-pipeline-through-di).

## Entry points and requirements

`luxon` is installed with the package; add it to your own dependencies when your code imports it.

The package needs Node.js: the root loads `node:net`, `node:path` and `node:url`, so it does not run in a browser. Everything except the crypto and compile cache helpers is exported from the root. Import by name:

```ts
import { TimeSpan, ResiliencePipelineBuilder, _check_arg, sleep } from '@spinajs/util';
```

The crypto helpers live in the subpath `@spinajs/util/crypto`; the root never loads `node:crypto`. The compile cache helpers live in `@spinajs/util/compile-cache`, so a launcher loads them without the rest of the package.

## Related packages

- [`@spinajs/exceptions`](../exceptions/README.md): `InvalidArgument`, `InvalidOperation` and the `Exception` base every error here extends.
- [`@spinajs/di`](../di/README.md): uses `isPromise` and `uniqueBy`; register a shared util instance there as a value or a singleton.
- [`@spinajs/log`](../log/README.md): `RetryingTarget` wraps a log target in a resilience pipeline.
- [`@spinajs/email-smtp-transport`](../email-smtp-transport/README.md), [`@spinajs/queue-amqp-transport`](../queue-amqp-transport/README.md), [`@spinajs/queue-stomp-transport`](../queue-stomp-transport/README.md), [`@spinajs/log-source-graphana-loki`](../log-source-graphana-loki/README.md): build their retry and timeout around sends with `ResiliencePipelineBuilder`.
- [`@spinajs/authn`](../authn/README.md): builds its login throttles on `KeyedBackoff`, `Throttle` and `MemoryThrottleStore`; `@spinajs/authn-orm` ships `DbThrottleStore`, a SQL `ThrottleStore`.
