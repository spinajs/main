# Trace a flow that spans several handlers

A chunked upload starts with one request, receives its chunks in many more, and ends with a "complete" call minutes later. `withSpan()` cannot cover that: its span ends when its callback returns. `LongSpanRegistry` keeps one span open under a key of your choice, so every handler of the flow adds to the same span, and the backend shows the whole session as one waterfall.

## When to use

- One business flow is driven by several requests, messages or callbacks: an upload session, a payment that waits for a provider callback, a device session.
- You want to see how long the whole flow took, which step was slow, and how many flows were abandoned.
- The handlers that start and end the flow run in the same process.

## What you need

- Packages: `@spinajs/telemetry-otel`, `@spinajs/di`.
- The OTLP export on (`otel.enabled: true`); see [Export traces and metrics to an OpenTelemetry Collector](01-export-to-a-collector.md). While it is off, the registry hands out no-op spans.
- A business id that is unique per flow (an upload id, a transaction id).

## Steps

1. Inject `LongSpanRegistry` into the service that owns the flow.
2. Call `open(key, name, attrs)` in the handler that starts the flow. Build the key from the flow id, and also put the id in the attributes so the backend can search for it.
3. Wrap each remote or slow step in `childSpan(key, name, attrs, fn)`. The step becomes a child of the long span, with its own timing and error status.
4. Mark milestones that have no duration with `event(key, name, attrs)`.
5. Call `close(key, 'ok' | 'error', attrs)` on every terminal path: success, failure and cancellation.

```ts sample
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { LongSpanRegistry } from '@spinajs/telemetry-otel';

interface ChunkStore {
  write(uploadId: string, index: number, data: Buffer): Promise<void>;
  assemble(uploadId: string): Promise<number>;
  discard(uploadId: string): Promise<void>;
}

declare const chunkStore: ChunkStore;

@Singleton()
@Injectable()
export class UploadSessions {
  @Autoinject(LongSpanRegistry)
  protected spans!: LongSpanRegistry;

  public begin(uploadId: string, fileName: string, expectedBytes: number): void {
    this.spans.open(this.key(uploadId), 'upload.session', {
      'upload.id': uploadId,
      'upload.file_extension': fileName.split('.').pop() ?? '',
      'upload.expected_bytes': expectedBytes,
    });
  }

  public async writeChunk(uploadId: string, index: number, data: Buffer): Promise<void> {
    await this.spans.childSpan(this.key(uploadId), 'upload.chunk', { 'chunk.index': index, 'chunk.bytes': data.length }, () =>
      chunkStore.write(uploadId, index, data),
    );
  }

  public async complete(uploadId: string): Promise<number> {
    const key = this.key(uploadId);
    try {
      const bytes = await this.spans.childSpan(key, 'upload.assemble', {}, () => chunkStore.assemble(uploadId));
      this.spans.event(key, 'upload.stored', { 'upload.bytes': bytes });
      this.spans.close(key, 'ok', { 'upload.state': 'completed', 'upload.bytes': bytes });
      return bytes;
    } catch (err) {
      this.spans.close(key, 'error', { 'upload.state': 'assemble_failed' });
      throw err;
    }
  }

  public async abort(uploadId: string, reason: 'client_cancelled' | 'quota_exceeded'): Promise<void> {
    await chunkStore.discard(uploadId);
    this.spans.close(this.key(uploadId), 'error', { 'upload.state': 'aborted', 'upload.abort_reason': reason });
  }

  private key(uploadId: string): string {
    return `upload-${uploadId}`;
  }
}
```

6. Set the orphan limit a little above the longest flow you expect. A session nobody completes or aborts is closed by the sweep after that age, with status `ERROR` and `orphaned: true`, so abandoned uploads are countable in the backend.

```js
// config/otel.js
export default {
  otel: {
    longSpan: {
      maxAgeMs: 2 * 60 * 60_000,
      sweepIntervalMs: 60_000,
    },
  },
};
```

## How it works

1. `open()` starts a span on `OtelTracing.tracer('spinajs')`, in the trace of the request that opens the flow, and keeps it in memory under the key, with its open time. A span already open under the same key is ended first, as `replaced` with status `ERROR`.
2. `childSpan()` looks the key up when it starts. With an open span it starts the child in a context built from that span, so the child sits under the long span; without one it is a standalone span. The child is active while `fn` runs, so the queries of `chunkStore.write()` sit under it. Errors of `fn` set `error.type` and status `ERROR` to the error's class and are re-thrown.
3. `close()` sets the attributes and the status, ends the span and forgets the key. The batch processor of `OtelTracing` exports it with the next batch.
4. A sweep timer runs every `otel.longSpan.sweepIntervalMs` while spans are open and ends every span older than `otel.longSpan.maxAgeMs` as orphaned. It is `unref()`'d and never keeps the process alive.
5. Every registry call catches its own errors and logs them at `warn` on the `otel` logger: tracing never breaks the upload.
6. At shutdown the registry closes the spans still open, as `error` with `shutdown: true`, before `OtelTracing` detaches its processor, so they are exported too.

The full method list and every guarantee are in [Long-lived spans](../02-long-lived-spans.md).

## Variations

- **A handler that may run outside a flow.** `event()` and `childSpan()` accept `undefined` as the key: the event is dropped, and the child span is a standalone span. No `if` around the call.
- **A flow resumed after a restart.** Open spans live in memory and are lost on restart. When a late chunk arrives for a session the registry does not know, open a new span and mark it:

```ts
if (!this.spans.has(key)) {
  this.spans.open(key, 'upload.session', { 'upload.id': uploadId, 'upload.resumed': true });
}
```

- **Attributes every long span needs.** Subclass the registry and add them in `open()`; see [Customizing the long-span registry](../05-customizing-the-long-span-registry.md).
- **A test that the flow closes its span.** Keep `otel.enabled: false` in the test configuration, so resolving `OtelTracing` attaches nothing. Then turn it on and start the export on an in-memory exporter: `start()` reads `otel.enabled` when it is called.

```ts sample
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { LongSpanRegistry, OtelTracing } from '@spinajs/telemetry-otel';

export async function abortedUploadIsAnError(): Promise<boolean> {
  const config = await DI.resolve(Configuration);
  const tracing = await DI.resolve(OtelTracing);

  config.set('otel.enabled', true);
  const exporter = new InMemorySpanExporter();
  tracing.start(new SimpleSpanProcessor(exporter));

  const spans = await DI.resolve(LongSpanRegistry);
  spans.open('upload-u1', 'upload.session', { 'upload.id': 'u1' });
  spans.close('upload-u1', 'error', { 'upload.state': 'aborted' });

  const [session] = exporter.getFinishedSpans();
  await DI.dispose();
  return session.name === 'upload.session' && session.attributes['upload.state'] === 'aborted';
}
```

## Pitfalls

- **The export is off.** The registry takes its tracer from `OtelTracing`, which hands out a no-op tracer while it is inactive. Keys are still stored and `has()` answers `true`, but nothing records, even with another span processor on the tracing hub.
- **A key shared by two flows.** A key per user or per device makes the second `open()` end the first span as `replaced`. Use the flow's own id.
- **Several processes.** The registry is in memory. When the "complete" request can land on another replica, that replica cannot close the span; the opening replica's sweep closes it as orphaned. Route a flow to one process, or trace each request on its own and connect them with an attribute.
- **A missing terminal path.** Every exit that does not call `close()` shows up as an orphan after `maxAgeMs`, with status `ERROR`. Close in `catch` blocks and cancellation handlers too.
- **Child spans leave the request trace.** `childSpan()` with an open key parents into the long span and ignores the active context, so the chunk span is not a child of the HTTP request span that ran it. Queries inside `fn` are children of the chunk span too.
- **Ids in span names.** Name spans `upload.session`, not `upload u1`, and keep ids in attributes, so the backend can group them.

## See also

- [Long-lived spans](../02-long-lived-spans.md)
- [Customizing the long-span registry](../05-customizing-the-long-span-registry.md)
- [Trace a unit of work with `withSpan`](../../tracing/recipes/01-trace-your-own-code.md)
- [Continue a trace across a process boundary](../../tracing/recipes/04-propagate-trace-context.md)
- [Export traces and metrics to an OpenTelemetry Collector](01-export-to-a-collector.md)
