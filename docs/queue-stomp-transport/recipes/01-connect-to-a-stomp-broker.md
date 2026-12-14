# Connect to a STOMP broker over WebSocket

Point a `queue.connections` entry at the WebSocket endpoint of ActiveMQ or another STOMP broker, trust your own certificate authority, and run several replicas without client-id clashes. You get one `StompQueueClient` per entry, connected before `QueueService` finishes booting.

## When to use

- Your jobs and events go through ActiveMQ (Classic or Artemis) or RabbitMQ with its Web-STOMP plugin.
- The broker sits behind TLS with an internal certificate authority.
- The same app runs as several replicas against one broker.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/queue-stomp-transport`. The TLS step also imports `ws` and `@stomp/stompjs`, which the transport depends on; add them to your own `package.json` when you import them.
- A WebSocket connector on the broker, eg. ActiveMQ's `ws://<host>:61614/ws`. The transport speaks STOMP over WebSocket only; a plain TCP STOMP port (`61613`) does not work.
- The `queue` configuration keys shared by all transports: [Connections and routing](../../queue/02-connections-and-routing.md).

## Steps

1. Install the transport.

```sh
npm install @spinajs/queue @spinajs/queue-stomp-transport
```

2. Add the connection entry, import the package once in the boot module, and register a WebSocket factory that trusts your CA. `QueueService` resolves the connection and waits for its first `CONNECTED` frame.

```ts sample
import '@spinajs/queue-stomp-transport';
import { readFileSync } from 'node:fs';
import { DI } from '@spinajs/di';
import { QueueService } from '@spinajs/queue';
import { STOMP_WEBSOCKET, StompQueueClient, StompWebSocketFactory } from '@spinajs/queue-stomp-transport';
import { IStompSocket, Versions } from '@stomp/stompjs';
import WebSocket from 'ws';

// config/app.ts and config/queue.ts
export const config = {
  app: { name: 'orders' },
  queue: {
    default: 'broker',
    connections: [
      {
        service: 'StompQueueClient',
        name: 'broker',
        host: 'wss://mq.internal.example.com:61619/ws',
        login: 'orders-service',
        password: process.env.MQ_PASSWORD,
        connectionTimeout: 15_000,
        defaultQueueChannel: '/queue/orders',
        defaultTopicChannel: '/topic/orders',
        defaultQueueDeadLetterChannel: '/queue/orders.dlq',
      },
    ],
  },
};

const internalCa = readFileSync('/etc/ssl/internal-ca.pem');

// an arrow function: @spinajs/di would construct a `function` declaration as a class
const withInternalCa: StompWebSocketFactory = (_container, host) =>
  new WebSocket(host, Versions.default.protocolVersions(), { ca: internalCa }) as unknown as IStompSocket;

DI.register(withInternalCa).asToken(STOMP_WEBSOCKET);

export async function startQueue() {
  // rejects when the broker refuses the login or cannot be reached
  const queue = await DI.resolve(QueueService);
  const broker = queue.get('broker') as StompQueueClient;

  console.log(`Connected to the broker as ${broker.ClientId}`);
}
```

3. Give every replica a stable, unique instance id. The client id is `<app.name>-<APP_ENV>-<name>`, here `orders-production-broker`, and ActiveMQ refuses a second connection with the same id. `QUEUE_INSTANCE_ID` is appended to it.

```sh
# replica 1 connects as orders-production-broker-worker-1
APP_ENV=production QUEUE_INSTANCE_ID=worker-1 node dist/index.js
```

## How it works

- Importing the package registers `StompQueueClient` under `QueueClient` and a factory under `StompQueueClient`. `@AutoinjectService('queue.connections', QueueClient)` matches `service: 'StompQueueClient'`, and the factory builds the client id, creates the client and awaits `resolve()`.
- `resolve()` checks `host` before it dials, builds the `stompjs` client with `login`, `passcode` (from `password`) and `client-id` in the `CONNECT` headers, and opens one socket per connect attempt through the factory registered under `STOMP_WEBSOCKET`.
- The first connect fails fast: a refused login (`ERROR` frame), a socket error or `connectionTimeout` rejects `resolve()`, and the boot fails with `UnexpectedServerError`. Reconnects start only after one successful connect; see [Keep working through broker restarts](02-keep-working-through-broker-restarts.md).

The full flow and every key: [STOMP connection](../01-stomp-connection.md). How the client id is built: [Client factory and client id](../05-client-factory-and-client-id.md).

## Variations

- **One connection only.** Put the factory in `options.webSocketFactory` of that entry instead of the token. It is called with no arguments, so it closes over the host; see [STOMP connection](../01-stomp-connection.md#websocket-tls-and-handshake-options-without-a-subclass).
- **Client certificates per connection.** Subclass `StompQueueClient` and override `createWebSocket()`; see [Extending the STOMP client](../06-extending-the-stomp-client.md#websocket-custom-tls-and-handshake-headers).
- **Rotating passwords or short-lived tokens.** Set `credentialProvider` to a DI name. The transport asks that provider for `login` and `passcode` before every connect and reconnect; see [Credential providers](../04-credential-providers.md).
- **RabbitMQ Web-STOMP.** Set `heartbeatIncoming: 0` and `heartbeatOutgoing: 0`; the transport defaults to 4 s heartbeats, which RabbitMQ Web-STOMP drops the connection for. Prefetch, durable subscriptions and scheduled delivery use ActiveMQ headers (`activemq.prefetchSize`, `activemq.subscriptionName`, `AMQ_SCHEDULED_DELAY`), so they work only as far as the broker honours them.
- **Raw `stompjs` settings.** Keys in `options`, such as `splitLargeFrames` or `maxWebSocketChunkSize`, are spread into the `stompjs` config over the heartbeats, timeouts and headers built from the entry. The lifecycle handlers (`onConnect`, `onStompError`, ...) are set after the spread, so yours there never run.

## Pitfalls

- **Credentials in the URL.** Put them in `login` and `password`, not in `host`. Log lines and errors print the broker URL without userinfo, query or fragment, and mask the configured `login` and `password` (4 or more characters) as `***`, also in frames the broker echoes. A secret in another `options.connectHeaders` header still prints at `trace`.
- **Plain `ws://` outside a trusted network.** `login` and `passcode` travel in the `CONNECT` frame; use `wss://`.
- **Replicas without `QUEUE_INSTANCE_ID`.** On ActiveMQ every replica after the first fails at boot; the error says to set `QUEUE_INSTANCE_ID` or `options.clientIdSuffix`. Keep the id stable across restarts: ActiveMQ keys durable subscriptions by client id.
- **A broker that is down at boot stops the app.** `QueueService` does not resolve. Start the broker first, or set a `connectionTimeout` that fits your network.
- **Resolving the client yourself.** `DI.resolve(StompQueueClient, [entry])` runs the factory again and opens a second connection with the same client id. Use `QueueService.get(name)`.
- **An `async` WebSocket factory.** It must return the socket, not a promise; a promise rejects `resolve()` with `InvalidArgument`.

## See also

- [STOMP connection](../01-stomp-connection.md)
- [Client factory and client id](../05-client-factory-and-client-id.md)
- [Credential providers](../04-credential-providers.md)
- [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md)
