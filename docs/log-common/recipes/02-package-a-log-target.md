# Package a log target that apps enable by name

Ship a log target as its own package: apps install it, import it once, and turn it on with a `type` in their logger config. The target below sends batches of JSON lines to an HTTP intake, keeps entries through outages, and hands the ones it gives up on to the app's fallback target. It depends on `@spinajs/log-common` and `@spinajs/di` only.

## When to use

- Several apps must send logs to the same place (a company log intake, a SIEM, a vendor API), and you want one tested target instead of a copy in each app.
- The target must not depend on `@spinajs/log`, so it can be published, versioned and tested on its own.
- One entry per request is too slow for the destination, and entries must survive a short outage.

## What you need

- Packages: `@spinajs/log-common` and `@spinajs/di` as dependencies of the target package. Apps that use it run `@spinajs/log`.
- Node 22 or a browser: the target uses the global `fetch`, and `BatchQueue` uses only timers.
- The target contract and batch queue: [Log targets](../06-log-targets.md) and [Batch queue](../08-batch-queue.md). For a target inside one app, see [Send error alerts to a webhook](../../log/recipes/06-ship-logs-to-a-service.md) instead.

## Steps

1. Type the options. Everything the app writes in the target definition lands in `this.Options`; the target's own settings sit in `this.Options.options`.
2. Make it `@PerInstanceCheck()` with a `name` check, so an app can configure two intakes (eg. audit and application logs) with the same `type`.
3. Create the `BatchQueue` in `resolve()`, drain it in `forceFlush()`, and stop it in `dispose()`.
4. Stamp the time in `write()`. An entry carries no timestamp, and a batch can be sent seconds (or, after an outage, minutes) later.
5. Decide per failure: requeue on a network error, `429` or `5xx`; drop on other `4xx`, because the intake will refuse the same batch again. Every dropped entry goes to `OnDropped`, and `write()` itself never rejects: this target owns its retries.

```ts sample
import { IInstanceCheck, Injectable, PerInstanceCheck } from '@spinajs/di';
import { BatchQueue, ICommonTargetOptions, ILogEntry, LogLevelToSeverityNumber, LogTarget, safeStringify } from '@spinajs/log-common';

export interface IIntakeTargetOptions extends ICommonTargetOptions {
  options: {
    url: string;
    apiKey?: string;
    maxBatch?: number;
    maxQueue?: number;
    flushIntervalMs?: number;
  };
}

interface IQueuedEntry {
  time: string;
  entry: ILogEntry;
}

@PerInstanceCheck()
@Injectable('IntakeTarget')
export class IntakeTarget extends LogTarget<IIntakeTargetOptions> implements IInstanceCheck {
  protected Queue!: BatchQueue<IQueuedEntry>;

  public __checkInstance__(creationOptions: IIntakeTargetOptions[]): boolean {
    return this.Options.name === creationOptions[0].name;
  }

  public resolve(): void {
    const { maxBatch = 100, maxQueue = 10_000, flushIntervalMs = 2_000 } = this.Options.options;

    this.Queue = new BatchQueue<IQueuedEntry>({
      maxBatch,
      maxQueue,
      flushIntervalMs,
      exportTimeoutMs: 10_000,
      onFlush: (batch) => this.deliver(batch),
      onOverflow: (dropped) => this.drop(dropped),
    });

    super.resolve();
  }

  public write(entry: ILogEntry): void {
    if (!this.Options.enabled) {
      return;
    }

    // deliver() handles its own failures; what can still reject here is the export timeout
    void this.Queue.enqueue({ time: new Date().toISOString(), entry }).catch(() => undefined);
  }

  public forceFlush(): Promise<void> {
    return this.Queue.forceFlush();
  }

  public async dispose(): Promise<void> {
    await this.Queue.shutdown();
  }

  protected async deliver(batch: IQueuedEntry[]): Promise<void> {
    const { url, apiKey } = this.Options.options;
    let status: number;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-ndjson', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: batch.map((item) => safeStringify(this.toRecord(item))).join('\n'),
      });
      status = response.status;
    } catch (err) {
      this.HasError = true;
      this.Error = err;
      this.Queue.requeueFront(batch);
      return;
    }

    if (status < 300) {
      this.HasError = false;
      this.Error = null;
      return;
    }

    this.HasError = true;
    this.Error = new Error(`Log intake answered ${status}`);

    if (status === 429 || status >= 500) {
      this.Queue.requeueFront(batch);
    } else {
      this.drop(batch);
    }
  }

  protected toRecord({ time, entry }: IQueuedEntry): Record<string, unknown> {
    return { time, severityNumber: LogLevelToSeverityNumber[entry.Level], ...entry.Variables };
  }

  protected drop(items: IQueuedEntry[]): void {
    for (const item of items) {
      this.OnDropped?.(item.entry);
    }
  }
}
```

6. Export the class from the package's entry module. Importing the package runs `@Injectable('IntakeTarget')`, which registers the type; apps must import it before the first logger resolves.
7. In the app, import the package once in the entry file and name the type in config. Put it first in a `FallbackGroupTarget`, so entries the intake drops go to a local file.

```ts
// app entry
import '@spinajs/log';
import '@acme/log-intake';
```

```js
// config/logger.js (in the app)
export default {
  logger: {
    targets: [
      { name: 'Console', type: 'ConsoleTarget' },
      {
        name: 'Ship',
        type: 'FallbackGroupTarget',
        options: {
          targets: [
            { name: 'Intake', type: 'IntakeTarget', options: { url: 'https://logs.example.com/v1/ingest', apiKey: process.env.LOG_INTAKE_KEY } },
            { name: 'IntakeSpill', type: 'JsonFileTarget', options: { path: 'logs/intake-dropped.ndjson' } },
          ],
        },
      },
    ],
    rules: [{ name: '*', level: 'info', target: ['Console', 'Ship'] }],
  },
};
```

8. Test the target without `@spinajs/log`: resolve it by its type with a definition, as the logger would, write entries built with `createLogMessageObject()`, and call `forceFlush()`.

```ts
// test/intake.test.ts (in the target package)
import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { createLogMessageObject, ILogEntry, LogLevel } from '@spinajs/log-common';
import { IntakeTarget } from '../src/index.js';

describe('IntakeTarget', () => {
  it('hands a batch the intake refuses to OnDropped', async () => {
    globalThis.fetch = async () => new Response(null, { status: 400 });

    const target = DI.resolve<IntakeTarget>('IntakeTarget', [{ name: 'test-intake', type: 'IntakeTarget', options: { url: 'https://intake.test' } }]);
    const dropped: ILogEntry[] = [];
    target.OnDropped = (entry) => dropped.push(entry);

    target.write(createLogMessageObject('Order %s shipped', '', LogLevel.Info, 'orders', {}, 'ORD-1'));
    await target.forceFlush();

    expect(dropped.map((e) => e.Variables.message)).to.deep.equal(['Order ORD-1 shipped']);
    expect(target.HasError).to.equal(true);
    await target.dispose();
  });
});
```

## How it works

```mermaid
sequenceDiagram
  participant L as FrameworkLogger (app)
  participant G as FallbackGroupTarget
  participant T as IntakeTarget
  participant Q as BatchQueue
  participant I as HTTP intake
  participant F as JsonFileTarget
  L->>G: write(entry)
  G->>T: write(entry)
  T->>Q: enqueue(time, entry)
  T-->>G: resolves at once
  Q->>T: onFlush(batch) on size or timer
  T->>I: POST ndjson
  I-->>T: 503
  T->>Q: requeueFront(batch)
  Q->>T: onFlush(batch) on the next tick
  T->>I: POST ndjson
  I-->>T: 400
  T->>F: OnDropped(entry) for each entry
```

- `@spinajs/log` builds a target by calling `DI.resolve(def.type, [def])`. The `LogTarget` constructor merges the definition over `{ enabled: true, layout }`, then DI calls `resolve()`, where the queue starts.
- `FallbackGroupTarget` moves to its next target only when `write()` rejects, and also sets each target's `OnDropped` to the next target's `write()`. A buffering target resolves at once and reports late losses through `OnDropped`, so the file receives exactly the entries the intake never took.
- `BatchQueue` runs one `onFlush` at a time, flushes on `maxBatch` or every `flushIntervalMs`, and drops the oldest entries past `maxQueue` to `onOverflow`. A requeued batch counts toward `maxQueue`, so a long outage ends in `OnDropped`, not in unbounded memory.
- `Log.flushAll()` and `removeTarget()` call `forceFlush()`; DI disposal calls `dispose()`, which flushes one last time.

See [Log targets](../06-log-targets.md#the-logtarget-contract) for the full contract and [Batch queue](../08-batch-queue.md) for the queue's timing rules.

## Variations

- **A text payload.** Render each entry with the definition's `layout`, as text targets do: `format(entry.Variables, this.Options.layout)` from `@spinajs/configuration-common`, which then becomes a dependency of the package.
- **Health checks.** `HasError` and `Error` are set after each delivery attempt and nothing in the framework reads them; a health check that holds the target instance can report them.
- **Fields from the request.** When the app sets ambient fields such as `requestId`, entries already carry them in `Variables`, and `toRecord()` sends them with no extra code. See [Ambient log context](../04-ambient-log-context.md).
- **Filters per target.** Apps add `filters` to the target definition (eg. a `RateLimitFilter`), and the logger applies them before `write()`; the target needs no code for it. See [Log filters](../07-log-filters.md).
- **Replace a shipped target.** Register under an existing type, eg. `@Injectable('JsonTarget')`, and import the package after `@spinajs/log`: the last registration of a name wins.

## Pitfalls

- **A singleton target with per-definition settings.** Without `@PerInstanceCheck()`, DI builds the type once and a second definition silently reuses the first one's URL.
- **Rejecting and calling `OnDropped` for the same entry.** Inside a `FallbackGroupTarget` the entry then reaches the fallback twice. A buffered target resolves and reports through `OnDropped`; an unbuffered one rejects. Never both.
- **Retrying every failure.** A `400` for a malformed record comes back on every retry and blocks the queue until `maxQueue` pushes it out. Requeue only what can succeed later.
- **A timestamp taken at delivery.** `new Date()` in `toRecord()` gives every entry of a batch the send time. Stamp in `write()`.
- **Throwing from `write()`.** A synchronous throw propagates out of the caller's `log.info()`. Keep `write()` free of work that can throw, or make it `async`.
- **Using the package before it is imported.** A `type` that is not registered resolves to `null`, and the first entry routed to it throws `Target <name> for rule <rule> not exists`. Import the package in the app's entry file, before any logger resolves.

## See also

- [Log targets](../06-log-targets.md)
- [Batch queue](../08-batch-queue.md)
- [Log entries](../03-log-entries.md)
- [Send error alerts to a webhook, with retries and a file fallback](../../log/recipes/06-ship-logs-to-a-service.md)
- [Log and measure from a library without depending on `@spinajs/log`](01-log-from-a-library.md)
