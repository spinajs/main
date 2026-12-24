# `@spinajs/log-source-graphana-loki`

A `@spinajs/log` target that batches log entries and pushes them to Grafana Loki over HTTP (`POST /loki/api/v1/push`), with retry, a bounded buffer and a drop hook for fallbacks.

## Install

```sh
npm install @spinajs/log-source-graphana-loki
```

Import the package once (for its side effect) so its target class registers in DI under `GraphanaLogTarget`. The package and DI names use the spelling `Graphana`.

## Features

| Feature | What it does |
| --- | --- |
| [Loki target](01-loki-target.md) | Send log entries to Loki: set the host, credentials, labels and line layout |
| [Delivery, retry and buffering](02-delivery-and-retry.md) | See when a batch is sent, retried, kept or dropped, and catch what is dropped |
| [Extending the Loki target](03-extending-the-loki-target.md) | Write a subclass that adds headers, retries differently or redacts the payload |
| [Recipes](recipes/README.md) | Step-by-step guides: cheap labels, Grafana Cloud, keeping logs when Loki is down |

## Quick start

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Log } from '@spinajs/log';
import '@spinajs/log-source-graphana-loki';

class AppConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      logger: {
        targets: [
          {
            name: 'Loki',
            type: 'GraphanaLogTarget',
            options: {
              host: 'http://loki:3100',
              labels: { app: 'billing-api' },
            },
          },
        ],
        rules: [{ name: '*', level: 'info', target: 'Loki' }],
      },
    };
  }
}

async function main() {
  DI.register(AppConfiguration).as(Configuration);
  await DI.resolve(Configuration);

  const log = DI.resolve(Log, ['billing']);
  log.info({ invoiceId: 'INV-1042' }, 'Invoice ${invoiceId} paid');

  // Push what is buffered now instead of waiting for the 3 s tick.
  await log.flush();
}

void main();
```

## Not in this package

It does not query Loki, create Loki tenants or read log files as Promtail does. It only pushes the entries your loggers write.

## Related packages

- [`@spinajs/log`](../log/README.md): the logger, rules, wrapper targets (`FallbackGroupTarget`) and the `LogTarget` contract this target implements.
- [`@spinajs/log-common`](../log-common/README.md): `LogTarget`, `BatchQueue` and the layout `format()` used to render each line.
- [`@spinajs/util`](../util/README.md): `ResiliencePipelineBuilder`, the retry engine behind every push.
- [`@spinajs/di`](../di/04-lifetimes.md#iinstancecheck-one-instance-per-option-set): the `@PerInstanceCheck()` lifetime the target uses.
- [`@spinajs/log-otlp`](../log-otlp/README.md): the OTLP target with the same batching and retry model.
