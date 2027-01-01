# Trace a unit of work with `withSpan`

The framework already traces HTTP requests, policies, queue messages and other work it runs. Your own steps (rendering a PDF, calling a pricing engine, importing a file) show up in the same trace when you wrap them in `withSpan`. You get one span per step, nested under the request or job that ran it, with your attributes and the error class when it fails.

## When to use

- A request is slow and the trace shows one long span with no detail inside.
- A background job or CLI command does several steps and you want to see which one fails or takes time.
- You want a business fact (an invoice id, a row count) on the trace next to the framework's spans.

## What you need

- Packages: `@spinajs/tracing`; `@opentelemetry/api` for `SpanKind` and the `Span` type.
- Spans are recorded only when a span processor is attached, for example the OTLP export of [`@spinajs/telemetry-otel`](../../telemetry-otel/README.md) or the console processor of [Send spans to a backend or the console](03-export-spans.md). Without one, `withSpan` still runs your code and creates trace ids, at almost no cost.

## Steps

1. Call `withSpan(name, options, fn)`. `options` are the OpenTelemetry `SpanOptions`: `attributes`, `kind`, `links`, `startTime`, `root`.
2. Do the work inside `fn`. It receives the span; set attributes or add events on it while the work runs.
3. Nest calls. A `withSpan` inside `fn` becomes a child of the outer span, and so does every framework span started there.
4. Return the result from `fn`: `withSpan` returns it, always as a `Promise`.

```ts sample
import { SpanKind } from '@opentelemetry/api';
import { withSpan } from '@spinajs/tracing';

interface InvoiceLine {
  sku: string;
  cents: number;
}

class TemplateNotFound extends Error {}

async function loadLines(invoiceId: number): Promise<InvoiceLine[]> {
  return [
    { sku: `A-${invoiceId}`, cents: 1200 },
    { sku: `B-${invoiceId}`, cents: 300 },
  ];
}

async function renderPdf(lines: InvoiceLine[], template: string): Promise<Buffer> {
  if (template === '') {
    throw new TemplateNotFound(`no template for ${lines.length} lines`);
  }
  return Buffer.from(JSON.stringify(lines));
}

export async function renderInvoice(invoiceId: number, template: string): Promise<number> {
  return withSpan('invoice.render', { attributes: { 'invoice.id': invoiceId } }, async (span) => {
    const lines = await withSpan('invoice.load-lines', {}, () => loadLines(invoiceId));
    span.setAttribute('invoice.line_count', lines.length);
    span.addEvent('lines.loaded');

    // A TemplateNotFound marks invoice.pdf and invoice.render ERROR and reaches the caller unchanged.
    const pdf = await withSpan('invoice.pdf', { kind: SpanKind.INTERNAL }, () => renderPdf(lines, template));
    return pdf.length;
  });
}
```

The trace of one call:

```text
invoice.render            invoice.id=42, invoice.line_count=2, event lines.loaded
├── invoice.load-lines
└── invoice.pdf
```

## How it works

1. `withSpan` starts the span with `tracer()`, the OpenTelemetry tracer named `@spinajs`, from the global provider.
2. It runs `fn` with the span active in the async context (`context.with`), so any span started inside, at any depth, takes it as parent.
3. When `fn` throws or rejects, it calls the error recorder, ends the span and rethrows the same error.
4. In every case it ends the span in `finally`. Do not call `span.end()` yourself.
5. The default recorder, `markSpanErrorType`, sets the `error.type` attribute to the error's class name and the status to ERROR with the class name as its message. It does not record the error's message or an `exception` event, because driver and validation errors embed query parameters and payloads in their text.

The HTTP request span and the spans under it are described in [Request storage and tracing](../../http/19-request-storage-and-tracing.md).

## Variations

- **Keep the error message.** Pass `markSpanError` as the fourth argument. It records an `exception` event and sets the status message to the error's message. Use it only when the message holds no user data.

  ```ts
  await withSpan('report.import', {}, () => importRows(file), markSpanError);
  ```

- **Use the shared attribute keys.** When your span carries a fact the framework also records (a principal, a tenant), use the `SpinaAttr` constant, so one query finds framework and app spans alike. See [Span attribute names](../01-span-attributes.md).
- **A span that does not fit one callback.** For work driven by events, start the span with `tracer().startSpan()` and end it yourself on every exit path. Such a span is not active; spans started in the handlers are not its children.

  ```ts sample
  import { EventEmitter } from 'node:events';
  import { markSpanErrorType, tracer } from '@spinajs/tracing';

  export function traceUpload(upload: EventEmitter, fileName: string): void {
    const span = tracer().startSpan('upload.receive', { attributes: { 'file.name': fileName } });
    let bytes = 0;

    upload.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
    });
    upload.once('end', () => {
      span.setAttribute('file.size', bytes);
      span.end();
    });
    upload.once('error', (err: unknown) => {
      markSpanErrorType(span, err);
      span.end();
    });
  }
  ```

- **Name the error type only.** `errorTypeOf(error)` returns the class name of an `Error`, or `typeof` of anything else. Use it for your own attributes or log fields.

## Pitfalls

- **Secrets in attributes.** Attributes are exported as they are. Put ids and counts on spans, not request bodies, tokens or e-mail addresses; see [What must not go into an attribute](../03-spans-and-trace-context.md#what-must-not-go-into-an-attribute).
- **Work that outlives `fn`.** A promise started inside `fn` and not awaited runs after the span ended; its child spans still point at the ended span. Await the work, or give it its own `withSpan`.
- **A span name per value.** ``withSpan(`invoice ${id}`, ...)`` creates a new name for each invoice and breaks grouping in the backend. Keep the name fixed and put the id in an attribute.
- **Expecting spans without a processor.** In the default id-only mode nothing records: attributes and events you set are dropped. Attach a processor first; see [Configure tracing](02-configure-tracing.md#how-it-works).

## See also

- [Spans and trace context](../03-spans-and-trace-context.md)
- [Span attribute names](../01-span-attributes.md)
- [Configure tracing: service name and sampling](02-configure-tracing.md)
- [Assert spans in tests](05-test-spans.md)
- [`@spinajs/telemetry-otel` tracing service](../../telemetry-otel/01-tracing-service.md)
