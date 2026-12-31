# Client id

Every STOMP connection sends a `client-id`. ActiveMQ refuses a second connection with an id that is in use, and it keeps durable topic subscriptions under the id. This page says how `StompQueueClient` builds the id, how to change it, and what to do before an upgrade from 3.x.

## How it works

1. The base is `clientId` of the connection entry, else `<app.name>-<APP_ENV>-<entry.name>`, read from the `Configuration` of the container that builds the client. A subclass gets the same base.
2. `options.clientIdSuffix`, else `QUEUE_INSTANCE_ID` of the environment, is appended as `-<suffix>` when it is not empty.
3. The id is built once, on the first read of `ClientId` in `resolve()`, and kept for the life of the client.

With the defaults, a connection named `activemq` in an app with `app.name: 'orders'` running with `APP_ENV=production` connects as `orders-production-activemq`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `app.name` | `string` | `'spinajs'` (from `@spinajs/configuration`) | | First part of the client id. |
| `process.env.APP_ENV` | `string` | `--env`, `APP_ENV`, `NODE_ENV`, else `'development'` | | Second part of the client id. |
| `queue.connections[].name` | `string` | none, required | | Last part of the client id. |
| `queue.connections[].clientId` | `string` | `undefined` | | Used as the client id base as is, without the app and environment. |
| `queue.connections[].options.clientIdSuffix` | `string` | `undefined` | | Per-instance suffix: the client id becomes `<base>-<suffix>`. |
| `QUEUE_INSTANCE_ID` (environment) | `string` | unset | | Suffix used when `options.clientIdSuffix` is not set. Give every replica a stable, unique value. |

```ts
// config/app.ts
export default {
  app: { name: 'orders' },
};
```

## Upgrading from 3.x

The id changes in two cases:

| Your app | Id in 3.x | Id in 4.0 |
| --- | --- | --- |
| does not set `app.name` | `no-app-<APP_ENV>-<name>` | `spinajs-<APP_ENV>-<name>` |
| uses a subclass of `StompQueueClient` without a factory of its own | `<name>` | `<app.name>-<APP_ENV>-<name>` |

ActiveMQ keeps a durable topic subscription under the client id and the subscription id. With a new id the app gets a new, empty subscription. The old one keeps its messages and collects more, nobody reads them, and nothing is logged. Queues, [virtual topics](03-consuming-retries-and-dead-letters.md) and subscriptions that are not durable do not depend on the id.

When you consume a topic durably, set `clientId` to the old id **before** the upgrade:

```ts
// config/queue.ts, an app without app.name that runs with APP_ENV=production
export default {
  queue: {
    connections: [{ service: 'StompQueueClient', name: 'activemq', host: 'ws://activemq:61614/ws', clientId: 'no-app-production-activemq' }],
  },
};
```

The suffix is still appended, as in 3.x. After an upgrade without this step, setting `clientId` brings the old messages back until the broker drops the subscription; [the reference configuration](../../packages/queue-stomp-transport/ACTIVEMQ.md#replicas) drops one after 7 days offline. Until then the old subscription uses space in the message store.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Client id | `protected buildClientId()` of `StompQueueClient` | base and suffix, as above | an id of your own | Override it in a subclass |

### Client id: custom implementation

Several replicas of one app with no suffix connect with the same client id, and ActiveMQ refuses every replica but the first. Setting `QUEUE_INSTANCE_ID` per replica is enough for most deployments. For an id made another way, override `buildClientId()` and register the subclass under `StompQueueClient`, so that every `service: 'StompQueueClient'` entry uses it:

```ts sample
import { hostname } from 'os';
import { DI, PerInstanceCheck } from '@spinajs/di';
import { StompQueueClient } from '@spinajs/queue-stomp-transport';

@PerInstanceCheck()
export class HostNamedStompClient extends StompQueueClient {
  protected buildClientId(): string {
    return `${super.buildClientId()}-${hostname()}`;
  }
}

DI.register(HostNamedStompClient).as(StompQueueClient);
```

A per-replica client id changes durable subscriptions: each replica gets its own durable subscription and its own copy of every topic message, and a replaced pod leaves its subscription behind. Keep durable topic consumers on a connection with a stable `clientId`, or consume jobs from `/queue/...` channels, which do not depend on the client id.

## Important behaviour

- Two processes with the same `app.name`, `APP_ENV` and connection `name`, no `clientId` and no suffix get the same client id, and ActiveMQ refuses the second one. Set a stable, unique `QUEUE_INSTANCE_ID` (or `options.clientIdSuffix`) per replica.
- `QUEUE_INSTANCE_ID` is read from the configuration, which copies the environment when it loads. A value set in `process.env` later is not seen.

## Best practices

- Set `app.name` in every app that uses this transport, so client ids in the broker console name the app, not `spinajs`.
- Set `APP_ENV` (or `--env`) per deployment, so staging and production sharing a broker do not collide.

## Related

- [STOMP connection](01-stomp-connection.md): the boot flow that sends the id.
- [Consuming, retries and dead letters](03-consuming-retries-and-dead-letters.md#important-behaviour): durable subscriptions and the client id.
- [Extending the STOMP client](06-extending-the-stomp-client.md): the other protected methods.
- [`@spinajs/configuration`](../configuration/README.md): `app.name` and `process.env.APP_ENV`.
