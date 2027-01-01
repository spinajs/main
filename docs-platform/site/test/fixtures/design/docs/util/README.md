# `@spinajs/util`

Utility functions and small building blocks shared across SpinaJS: argument validation, an immutable `TimeSpan`, a resilience pipeline, caches and crypto.

## Install

```sh
npm install @spinajs/util
```

## Features

| Feature | What it does |
| --- | --- |
| [TimeSpan](05-timespan.md) | Immutable duration: construction, parsing, arithmetic, comparison |

## Quick start

```ts
import { TimeSpan } from '@spinajs/util';

TimeSpan.fromMinutes(90).totalHours; // 1.5
```

## Related packages

- [`@spinajs/http`](../http/README.md)
