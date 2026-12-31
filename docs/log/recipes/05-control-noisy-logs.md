# Keep noisy and repeated log lines under control

Drop the lines nobody reads, collapse repeats, and cap the lines a client can trigger at will, without touching the code that logs them. Filters sit between the log call and the targets, for every logger or for one target only.

## When to use

- Health checks or polling write the same line every few seconds.
- An outage makes one warning repeat thousands of times a minute.
- A client can make your service log at will (refused requests, bad tokens), and that must not fill the disk.
- A pager or alert sink should get a bounded number of errors.
- Secrets must not reach any target.

## What you need

- Packages: `@spinajs/log`, `@spinajs/configuration`
- Log variable data as fields (`log.warn({ ip }, 'login refused')`), not inside the message. Filters key on fields and on a stable message.

## Steps

1. Put cheap, broad drops first in `logger.filters`: `MatchFilter` tests a field (default `message`) against a regex and keeps or drops matches.
2. Collapse exact repeats with `WhenRepeatedFilter`: within `timeout` seconds a repeated message is dropped, and the next one after the window gets ` (xN)`.
3. Cap a noisy line with `RateLimitFilter`. Scope it with `logger`, `where`, `level` and `maxLevel`, so only that line is limited; split it into buckets with `key`.
4. Give a sink its own limits with per-target `filters`. They apply to that target only; the console still gets everything.

```js title="config/logger.js"
export default {
  logger: {
    filters: [
      { type: 'MatchFilter', pattern: '^GET /(health|ready)', mode: 'drop' },
      { type: 'WhenRepeatedFilter', timeout: 30 },
      { type: 'RateLimitFilter', logger: 'auth.*', where: { event: 'login-refused' }, key: 'ip', limit: 1, intervalSeconds: 60 },
      { type: 'RateLimitFilter', logger: 'auth.*', where: { event: 'login-refused' }, limit: 50, intervalSeconds: 60 },
    ],
    targets: [
      { name: 'Console', type: 'ConsoleTarget' },
      {
        name: 'Pager',
        type: 'JsonFileTarget',
        options: { path: 'logs/pager.ndjson' },
        filters: [{ type: 'RateLimitFilter', limit: 20, intervalSeconds: 60, key: 'logger' }],
      },
    ],
    rules: [
      { name: '*', level: 'info', target: 'Console' },
      { name: '*', level: 'error', target: 'Pager' },
    ],
  },
};
```

5. Log every occurrence in code. Give the lines a filter must find a stable marker field, here `event`.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log } from '@spinajs/log';

async function main() {
  await DI.resolve(Configuration);
  const http = DI.resolve(Log, ['http.access']);
  const auth = DI.resolve(Log, ['auth.login']);
  const cache = DI.resolve(Log, ['cache']);

  for (let i = 0; i < 100; i++) {
    http.info('GET /health 200');
    cache.warn({ host: 'redis-1' }, 'cache unreachable, serving from database');
    auth.warn({ event: 'login-refused', ip: `203.0.113.${i % 3}`, email: 'ann@example.com' }, 'login refused from ${ip}');
  }
}

void main();
```

Of 300 calls the console gets 4 lines: no health checks, one cache warning, and one refused login per IP. The next cache warning after 30 s ends with ` (x99)`. When an attacker varies the IP, the second `RateLimitFilter` still caps the refusals at 50 a minute.

## How it works

- `logger.filters` run once per entry, in order, after the level gate and before any target. A filter returns the entry to keep it, a changed entry to rewrite it, or `null` to drop it for every target.
- Per-target `filters` run on a copy of the entry for that one target, so their drops and notes stay there.
- Every shipped filter is `@NewInstance()`: each logger, and each logger-target pair, has its own counters. A limit in `logger.filters` without `logger` limits each logger on its own, not the process.
- `RateLimitFilter` keeps the first `limit` entries per window and bucket. With `reportSuppressed` (default `true`), the first kept entry of the next window gets ` (N suppressed)` and a `suppressed` field.
- Neither `RateLimitFilter` nor `WhenRepeatedFilter` has a timer: the count shows up only when the bucket logs again after its window.

See [Filters](../09-filters.md) for every option and the order rules.

## Variations

- **Redact secrets with your own filter.** A filter is a `LogFilter` registered under the `type` name config uses. Copy `Variables` before you change them: in `logger.filters` one entry object is shared by every target.

  ```ts sample
  import { Injectable, NewInstance } from '@spinajs/di';
  import { ILogEntry, ILogFilterOptions, LogFilter } from '@spinajs/log';

  interface IRedactFilterOptions extends ILogFilterOptions {
    fields?: string[];
  }

  // config: logger.filters: [{ type: 'RedactFilter', fields: ['password', 'token', 'authorization'] }]
  @Injectable('RedactFilter')
  @NewInstance()
  export class RedactFilter extends LogFilter {
    protected fields: Set<string>;

    constructor(options?: IRedactFilterOptions) {
      super(options);
      this.fields = new Set((options?.fields ?? ['password', 'token']).map((f) => f.toLowerCase()));
    }

    public apply(entry: ILogEntry): ILogEntry {
      const hits = Object.keys(entry.Variables).filter((k) => this.fields.has(k.toLowerCase()));
      if (hits.length === 0) {
        return entry;
      }

      const variables = { ...entry.Variables };
      for (const key of hits) {
        variables[key] = '[redacted]';
      }
      return { Level: entry.Level, Variables: variables };
    }
  }
  ```

  Import the module before the first logger resolves. See [Custom filters](../10-custom-filters.md).

- **Keep only some lines.** `{ type: 'MatchFilter', field: 'logger', pattern: '^payments', mode: 'keep' }` as a per-target filter makes a target take only `payments*` loggers.
- **Limit one noisy module, never its errors.** `{ type: 'RateLimitFilter', logger: 'queue.*', maxLevel: 'warn', key: 'message', limit: 5, intervalSeconds: 30 }`.
- **A warning that only matters once.** In code, `log.warnOnce('legacy-config', 'the legacy config format is deprecated')` writes once per process per logger name.
- **Your own bucket.** Subclass `RateLimitFilter` and override `keyOf(entry)`, eg. to bucket by the host of a URL field. See [Extending a shipped filter](../10-custom-filters.md#extending-a-shipped-filter-rate-limit-per-host-of-a-url).

## Pitfalls

- **An unscoped limit drops errors too.** `{ type: 'RateLimitFilter', limit: 10, intervalSeconds: 60 }` in `logger.filters` caps every level. Add `maxLevel: 'warn'` or a `logger` / `where` scope.
- **A bucket per client value without a total cap.** `key: 'ip'` alone lets a client get one line per request by varying the value. Chain a second filter with the same scope and no `key`, as in the config above.
- **Ids in the message.** `log.warn('cache miss for order %d', orderId)` makes every message unique, so `WhenRepeatedFilter` never collapses it. Use `log.warn({ orderId }, 'cache miss')`.
- **Filtering by level.** Prefer a rule's `level` / `maxLevel` over `LevelFilter`: rules stop the call before the entry is built; filters run after.
- **A broken limit fails the boot.** A missing `limit` or `intervalSeconds`, or an unknown level name, throws `InvalidOption` when the logger resolves. A missing or invalid `MatchFilter` pattern passes everything and prints one `console.warn`.

## See also

- [Filters](../09-filters.md)
- [Custom filters](../10-custom-filters.md)
- [Configuration and rules](../02-configuration-and-rules.md)
- [Add logging to a service](01-add-logging-to-a-service.md)
