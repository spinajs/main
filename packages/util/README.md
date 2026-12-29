# @spinajs/util

Utility functions shared across the `@spinajs` framework — argument validation, functional/async combinators, a `TimeSpan` duration type, a Polly-style resilience pipeline, and an assortment of small helpers.

```ts
import { TimeSpan, ResiliencePipelineBuilder, _check_arg, sleep } from '@spinajs/util';
```

Everything except the crypto and compile cache helpers is exported from the package root; import by name.

## Documentation

Every helper has a page in [`docs/util`](../../docs/util/README.md).

## Highlights

**Resilience** — compose strategies into a reusable pipeline:

```ts
const pipeline = new ResiliencePipelineBuilder<Buffer>()
  .addTimeout(TimeSpan.fromSeconds(10))
  .addRetry({ MaxRetryAttempts: 3, BackoffType: BackoffType.Exponential, UseJitter: true })
  .build();

const data = await pipeline.execute(() => downloadAsync());
```

**TimeSpan** — an immutable duration accepted anywhere a `TimeSpanLike` is expected:

```ts
TimeSpan.fromHours(2).add(TimeSpan.fromMinutes(30)).toString(); // '02:30:00'
TimeSpan.parse('1.02:30:45')?.totalHours;                        // 26.5125
```

**Args** — validate and normalize inputs at a boundary:

```ts
const email = _check_arg(_is_string(), _trim(), _to_lower(), _is_email())(input, 'email');
```

## Development

```bash
npm run build    # compile (tsc) to lib
npm test         # run the mocha/ts-node test suite
npm run coverage # the same suite under c8
```

## License

MIT
