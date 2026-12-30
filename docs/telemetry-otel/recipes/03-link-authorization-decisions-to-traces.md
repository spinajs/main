# Link authorization decisions to traces

When `@spinajs/authz` denies a check, the decision gets an id, and the `AccessDenied` error carries it. This recipe puts that id on the span that was active during the check, and ships each decision record as an OpenTelemetry log record with the trace id. Starting from a 403, a trace or a log line, you find the other two.

## When to use

- Support hands you a 403 and you need the trace of the request that was denied.
- A trace shows a failed request and you want the decision that stopped it: permission, resource, principal, deny reason.
- Security wants decision records in the same backend as traces and logs, not in a separate store.

## What you need

- Packages: `@spinajs/telemetry-otel`, `@spinajs/authz`, `@spinajs/di`.
- `@opentelemetry/sdk-logs` and `@opentelemetry/api-logs` in your app, plus a log record exporter (`@opentelemetry/exporter-logs-otlp-http` for OTLP). This package does not register a global OpenTelemetry `LoggerProvider`, and neither does `@spinajs/log-otlp`.
- Traces exported as in [Export traces and metrics to an OpenTelemetry Collector](01-export-to-a-collector.md).

## Steps

1. Register a global `LoggerProvider` with an exporter. `OtelDecisionLog` emits through `logs.getLogger('@spinajs/authz')`; without a provider the records are dropped.
2. Register `OtelDecisionTraceContext` as the `DecisionTraceContext` of authz. Each logged decision then reads its trace and span id from the active OpenTelemetry span, and sets `spina.authz.decision_id` on that span.
3. Register `OtelDecisionLog` as the `DecisionLog`. Neither class is registered by importing the package.
4. Do all three before the app boots: the authz host looks both services up when it boots a domain.

```ts sample
import { logs } from '@opentelemetry/api-logs';
import { BatchLogRecordProcessor, ConsoleLogRecordExporter, LoggerProvider } from '@opentelemetry/sdk-logs';
import { DecisionLog, DecisionTraceContext } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { OtelDecisionLog, OtelDecisionTraceContext } from '@spinajs/telemetry-otel';

// Swap ConsoleLogRecordExporter for an OTLP log exporter in production.
const decisionLogs = new LoggerProvider();
decisionLogs.addLogRecordProcessor(new BatchLogRecordProcessor(new ConsoleLogRecordExporter()));
logs.setGlobalLoggerProvider(decisionLogs);

DI.register(OtelDecisionTraceContext).as(DecisionTraceContext);
DI.register(OtelDecisionLog).as(DecisionLog);

export async function shutdown(): Promise<void> {
  // Authz writes its last batch of records while the container is disposed.
  await DI.dispose();
  await decisionLogs.shutdown();
}
```

5. Choose which decisions are logged under `authz.decisionLog`. The default logs denials only.

```js
// config/authz.js
export default {
  authz: {
    decisionLog: {
      mode: 'sampled',
      allowSampleRate: 0.05,
    },
  },
};
```

6. Log the decision id where you handle a denial, so a 403 reported by a user leads to its trace:

```ts sample
import { AccessDenied } from '@spinajs/authz';

export function describeDenial(err: unknown): string | undefined {
  if (err instanceof AccessDenied) {
    return `denied ${err.decision.permission} (${err.decision.reason?.code ?? 'no reason'}), decision ${err.decision.id ?? 'not logged'}`;
  }
  return undefined;
}
```

In the backend, search spans by `spina.authz.decision_id` and log records by the same attribute.

## How it works

1. With `authz.decisionLog.mode` other than `off` and a `DecisionLog` registered, each authz domain gets a decision log tap when it boots. Without a `DecisionLog` there is no decision log tap, and the trace context is not used: a `DecisionTap` of the application's own still gives each decision an id, but only the decision log tap reads `OtelDecisionTraceContext`.
2. For each decision the mode selects, the tap takes the trace and span id from `OtelDecisionTraceContext.current()`, builds the record, and calls `annotate(id)`, which sets `spina.authz.decision_id` on the active span. A decision the mode skips is not annotated.
3. Records are buffered and written in batches (`authz.decisionLog.batch.size`, default 100, or every `batch.flushMs`, default 1000 ms). A failed write is logged and dropped; it never fails the check.
4. `OtelDecisionLog.write()` emits one log record per decision: severity `WARN` for a denial, `INFO` for an allow, body `authz decision deny <permission> on <resource>`, and the attributes below.

| Attribute | Value |
| --- | --- |
| `spina.authz.decision_id` (the exported constant `SPINA_AUTHZ_DECISION_ID`) | The decision id, also on the span and in `AccessDenied.decision.id` |
| `trace_id`, `span_id` | The trace and span of the check, when one was active |
| `spina.authz.domain`, `spina.authz.permission`, `spina.authz.resource` | What was checked |
| `spina.authz.principal`, `spina.authz.actor` | Who asked; the actor only when one acted on behalf of the principal |
| `spina.authz.allowed`, `spina.authz.reason`, `spina.authz.cached` | The outcome; the reason only on a denial that has one |
| `spina.authz.policy_hash`, `spina.authz.inputs_hash` | The policy and the inputs the decision read, for a replay |
| `spina.tenant.id` | The tenant scope, when the check ran in one |

The trace and span ids are attributes, not the log record's own trace context: records are written in batches, after the request's context is gone.

## Variations

- **OTLP instead of the console.** With `@opentelemetry/exporter-logs-otlp-http` installed, pass its exporter to the batch processor and point it at your collector's logs endpoint:

```ts
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';

decisionLogs.addLogRecordProcessor(new BatchLogRecordProcessor(new OTLPLogExporter({ url: 'http://otel-collector:4318/v1/logs' })));
```

- **Only the span attribute.** You still need a `DecisionLog`, because only its decision log tap sets the attribute; a `DecisionTap` of your own does not. Register your own `DecisionLog` subclass that keeps records elsewhere, and keep `OtelDecisionTraceContext`.
- **Every decision.** `mode: 'all'` logs allows too. Expect one record per check: on a busy API prefer `'sampled'`, which always logs denials and the `allowSampleRate` share of allows.

## Pitfalls

- **No global `LoggerProvider`.** The records go to the OpenTelemetry no-op logger and disappear without a warning. Register the provider before the first denial.
- **Registered after boot.** A domain picks its `DecisionLog` and `DecisionTraceContext` when it boots; a registration made later is not used by that domain.
- **Another OpenTelemetry SDK registered a logger provider first.** `logs.setGlobalLoggerProvider()` does not replace an existing global; it returns the one already set. Add your processor to that provider instead.
- **Personal data in records.** `spina.authz.principal` and `spina.authz.resource` name a user and a row. Treat the logs backend as you treat your audit store.
- **A denial without an id.** `AccessDenied.decision.id` is set only while a `DecisionTap` (the decision log tap is one) is registered, and only on a top-level denial.

## See also

- [Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md)
- [Host boot and configuration](../../authz/04-host-boot-and-configuration.md)
- [Tracing service](../01-tracing-service.md)
- [Export traces and metrics to an OpenTelemetry Collector](01-export-to-a-collector.md)
