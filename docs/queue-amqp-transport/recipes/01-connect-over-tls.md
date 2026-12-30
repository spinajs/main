# Connect to RabbitMQ over TLS

Point a `queue.connections` entry at your RabbitMQ broker with an `amqps://` URL, a vhost, credentials kept out of the URL, and heartbeats on. The client reconnects on its own after the broker or the network drops it, and a health check can read whether it is connected.

## When to use

- Your app sends or consumes queue messages through RabbitMQ and the broker runs outside the app's host.
- Credentials and the CA certificate come from the environment or from files, not from the config file.
- A load balancer or orchestrator probes the app and should see when the broker is gone.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/queue-amqp-transport`, `@spinajs/di`.
- A RabbitMQ user with access to the vhost, and the CA certificate that signed the broker's TLS certificate.
- The `queue` configuration of [`@spinajs/queue`](../../queue/02-connections-and-routing.md): `queue.default`, `queue.connections`, `queue.routing`.

## Steps

1. Import `@spinajs/queue-amqp-transport` once in the app entry, before `QueueService` resolves. The import registers `AmqpQueueClient` under the `QueueClient` token.
2. Add a connection with `service: 'AmqpQueueClient'`. Write the broker as an `amqps://` URL: its path is the vhost and `?heartbeat=` sets the heartbeat in seconds. Put the user in `login` and the password in `password`, both outside the URL.
3. Pass the TLS options under `options`: `ca` and `servername` go to Node's `tls.connect()`.
4. Set `reconnectDelay` to the pause before the first reconnect attempt, and `defaultQueueDeadLetterChannel` so failed messages are kept (see [Retry and dead-letter messages on RabbitMQ](03-retry-and-dead-letter.md)).
5. Read `IsConnected` from the client in your health check. `QueueService.get(name)` returns the client of a connection.

```ts sample
import '@spinajs/queue-amqp-transport';
import { readFileSync } from 'node:fs';
import { DI } from '@spinajs/di';
import { QueueService } from '@spinajs/queue';
import { AmqpQueueClient } from '@spinajs/queue-amqp-transport';

// config/queue.ts
export const config = {
  queue: {
    default: 'rabbit',
    connections: [
      {
        service: 'AmqpQueueClient',
        name: 'rabbit',
        host: 'amqps://rabbitmq.internal:5671/shop?heartbeat=30',
        login: process.env.RABBIT_USER,
        password: process.env.RABBIT_PASSWORD,
        reconnectDelay: 2000,
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
        defaultQueueDeadLetterChannel: '/queue/dead-letter',
        options: {
          ca: [readFileSync('/etc/rabbitmq/ca.pem')],
          servername: 'rabbitmq.internal',
        },
      },
    ],
  },
};

export async function isBrokerConnected(): Promise<boolean> {
  const queue = await DI.resolve(QueueService);
  const client = queue.get('rabbit');

  return client instanceof AmqpQueueClient && client.IsConnected;
}
```

## How it works

- `buildConnectionTarget()` turns the URL into an amqplib connect object, never a URL string, so `login` and `password` apply to a URL host. The URL path, kept percent-encoded, becomes the vhost; `heartbeat`, `frameMax` and `locale` come from the query string.
- The client opens one connection and two channels: a confirm channel for publishing, so `emit()` resolves only after the broker acked the message, and a plain channel for consuming. The broker shows the connection as `<app.name>-<APP_ENV>-<name>` unless the entry sets `clientId`.
- When the connection or one of its channels closes, `IsConnected` turns `false` and the client reconnects. It waits `reconnectDelay` ms (default `5000`) before the first attempt and longer before each further one, up to `options.maxReconnectDelay` (default one minute), without a limit on the attempts. On success it restarts every consumer and publishes the messages that still wait.
- `dispose()` of `QueueService` closes the channels and the connection, and rejects the emits still waiting for a reconnect.

Full flow, every key and the TLS options: [AMQP connection](../01-amqp-connection.md).

## Variations

- **Log in with a client certificate.** Add `cert`, `key` and `credentials: credentials.external()` (from `amqplib`) under `options` and drop `login` / `password`; see [the example](../01-amqp-connection.md#log-in-with-a-client-certificate).
- **A plain host name instead of a URL.** `host: 'rabbitmq.internal'` with `port` and `options.vhost` connects with `protocol: 'amqp'`, without TLS. Use it on a trusted network or with a local broker.
- **Several cluster nodes.** The transport dials one host. Override `createConnection()` in a subclass to try several nodes in turn; see [Socket connection: custom implementation](../01-amqp-connection.md#socket-connection-custom-implementation).
- **Reconnect sooner after a long outage.** Lower `options.maxReconnectDelay`, eg. to `10000`: the client then tries at least every 10 seconds.

## Pitfalls

- **The first connect is not retried.** When the broker is down at boot, `QueueService` fails to resolve. Only later drops are reconnected.
- **An `emit()` during an outage waits for the reconnect**, about four minutes with the defaults, then rejects. A request handler that awaits it waits as long; lower `options.emitReconnectTimeout` (default `60000` ms for each attempt), see [Publishing](../03-publishing.md#important-behaviour).
- **`heartbeatIncoming`, `heartbeatOutgoing`, `connectionTimeout`, `debug` and `credentialProvider` are ignored** by this transport. Set the heartbeat in seconds with `?heartbeat=` or `options.heartbeat`; without one, heartbeats are off and a dead TCP connection may go unnoticed.
- **TLS needs an `amqps://` URL.** With a plain host name, `ca`, `cert` and the other TLS options have no effect.
- **Credentials in the URL win** over `login` and `password`, even when the URL carries only one of them. With neither, amqplib logs in as `guest`.
- **A malformed `host` is refused before any connect** with `InvalidArgument`: an unencoded `/`, `?`, `#` or `@` in URL credentials, or `broker:5672` as a plain host. Percent-encode the URL, or move the port to `port` and the credentials to `login` / `password`.
- **`options.clientProperties` replaces the whole default**, so the broker loses the connection name unless you set `connection_name` yourself.

## See also

- [AMQP connection](../01-amqp-connection.md)
- [Fan out events and share jobs across workers](02-fan-out-events-and-share-jobs.md)
- [Connections and routing](../../queue/02-connections-and-routing.md)
