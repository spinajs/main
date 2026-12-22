# STOMP connection

A `queue.connections` entry with `service: 'StompQueueClient'` becomes one `StompQueueClient`: a `stompjs` client over a `ws` WebSocket to the broker. This page covers how the entry selects the client, the first connect at boot, heartbeats and reconnect, readiness checks and shutdown.

## How it works

Boot, when `DefaultQueueService` from `@spinajs/queue` resolves:

1. `@AutoinjectService('queue.connections', QueueClient)` reads every entry and looks for a class registered under `QueueClient` whose name equals `entry.service`. `StompQueueClient` is registered there by `@Injectable(QueueClient)` when the package is imported.
2. The entry is checked against the options schema of the class: strings from environment variables are converted, defaults are filled in and a bad entry throws `InvalidConfiguration` with the path, the entry name and the key, so nothing is dialled. DI resolves `StompQueueClient` with the checked copy as its options. The last registration under `StompQueueClient` is the [client factory](05-client-factory-and-client-id.md), so the factory runs:
   1. it reads `app.name` (default `'no-app'`) and `process.env.APP_ENV` (default `'development'`) from `Configuration`, or throws `InvalidOperation` when there is no `Configuration`;
   2. it checks the options again, for a caller that used `DI.resolve(StompQueueClient, [options])`, and calls `new StompQueueClient({ ...entry, clientId: entry.clientId ?? '<app.name>-<APP_ENV>-<entry.name>' })`;
   3. it awaits `client.resolve()` and returns the client.
3. `StompQueueClient.resolve()` rejects with `InvalidArgument` when `ws` cannot open `host`, unless `options.webSocketFactory` is a function: not a URL, a scheme other than `ws:`, `wss:`, `http:`, `https:` or `ws+unix:`, a `#fragment`, or a `ws+unix:` URL without a socket path. Otherwise it builds the `stompjs` `Client` through `createClient(config)`:
   - `brokerURL` is `host`; `connectHeaders` carry `client-id`, and `login` and `passcode` (from `password`) when they are set;
   - `reconnectDelay`, `heartbeatIncoming`, `heartbeatOutgoing` and `connectionTimeout` come from the entry;
   - every key of `entry.options` is spread over the values above;
   - `webSocketFactory` comes after that spread. It calls `options.webSocketFactory` when that is a function, else `createWebSocket()`, which calls the factory registered under `STOMP_WEBSOCKET`; the default, `createStompWebSocket`, opens `new WebSocket(host, <STOMP protocol versions>)` from `ws`. Any other value of `options.webSocketFactory`, `null` included, counts as unset. A throw from either, or a value that is not a socket, is caught; see "Important behaviour".
4. It sets `client.debug` to log `stompjs` output at `trace`, or at `debug` when `entry.debug` is `true`.
5. When `entry.credentialProvider` is set, it installs `beforeConnect`, which asks the [credential provider](04-credential-providers.md) for fresh credentials before every connect. A provider that fails before the first connect deactivates the client and rejects `resolve()` with `UnexpectedServerError`; after it, the reconnect goes ahead with the previous credentials.
6. It installs `onConnect`, `onStompError`, `onWebSocketError`, `onWebSocketClose`, `onChangeState`, `onDisconnect` and `onUnhandledMessage`, then calls `client.activate()`.
7. `onConnect` replays all tracked subscriptions, flushes emits buffered while disconnected and resolves `whenReady()` callers. The first `onConnect` resolves `resolve()`.
8. A broker `ERROR` frame (`onStompError`, eg. a bad login) or a WebSocket error (`onWebSocketError`) **before** the first connect deactivates the client and rejects `resolve()` with `UnexpectedServerError`, and the boot fails. The one failure that is retried is a first socket that closes with no error before `CONNECTED`: it is dialled again on the reconnect backoff, or, with `reconnectDelay: 0`, rejects `resolve()` too.
9. `DefaultQueueService` stores the client in its connection map under `entry.name`.

After the first connect, errors are only logged. A dropped socket logs its close code and reason, and the transport reconnects through the `@spinajs/util` retry pipeline: the first attempt starts at once, unless the connection had lived less than `reconnectDelay`: then the loop waits one backoff first. Failed attempts wait `reconnectDelay * 2^(n-1)` ±50 % jitter, at most `options.maxReconnectDelay`. Each attempt that connects runs step 7 again; each failed one is logged at `warn` with its reason and the next delay.

```mermaid
sequenceDiagram
  participant QS as DefaultQueueService
  participant DI
  participant F as client factory
  participant C as StompQueueClient
  participant S as stompjs Client
  participant B as Broker
  QS->>DI: @AutoinjectService('queue.connections', QueueClient)
  DI->>DI: entry.service === 'StompQueueClient'
  DI->>F: factory(container, entry)
  F->>C: new StompQueueClient({ ...entry, clientId })
  F->>C: resolve()
  C->>S: createClient(config), activate()
  S->>B: WebSocket via createWebSocket(), CONNECT (login, passcode, client-id)
  alt CONNECTED
    B-->>S: CONNECTED
    S->>C: onConnect: replay subscriptions, flush emits
    C-->>F: resolve() fulfilled
    F-->>QS: Connections.set(entry.name, client)
  else ERROR frame or socket error
    S->>C: onStompError / onWebSocketError
    C->>S: deactivate()
    C-->>QS: UnexpectedServerError, boot fails
  end
```

## Configuration

Each entry of `queue.connections` that uses this transport:

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `queue.connections[].service` | `string` | none, required | `'StompQueueClient'` or the class name of a [subclass](06-extending-the-stomp-client.md) | Selects this transport. |
| `queue.connections[].name` | `string` | none, required | unique per app | Connection name: the key in `QueueService.get(name)`, the target of `queue.default` and `queue.routing.*.connection`, and part of the `client-id`. |
| `queue.connections[].host` | `string` | none, required | `ws://` or `wss://` URL, not empty | Broker WebSocket endpoint, eg. `ws://activemq:61614/ws`. |
| `queue.connections[].login` | `string` | `undefined` | | STOMP `login` header. |
| `queue.connections[].password` | `string` | `undefined` | | STOMP `passcode` header. |
| `queue.connections[].clientId` | `string` | `undefined` | | Base of the `client-id` header. The shipped factory uses it when set, else `<app.name>-<APP_ENV>-<name>`; see [Client factory](05-client-factory-and-client-id.md). Built without the factory, it falls back to `name`. |
| `queue.connections[].credentialProvider` | `string` | `undefined` | a DI name of an `IQueueCredentialsProvider` | Fetch credentials before every connect; see [Credential providers](04-credential-providers.md). |
| `queue.connections[].reconnectDelay` | `number` (ms) | `5000` | `>= 0`; `0` turns auto-reconnect off | Base delay of the exponential reconnect backoff. After a drop the first attempt starts at once, unless the connection had lived less than `reconnectDelay`: then the loop waits one backoff first. |
| `queue.connections[].heartbeatIncoming` | `number` (ms) | `4000` | `>= 0`; `0` turns it off | Heartbeat the client expects from the broker. |
| `queue.connections[].heartbeatOutgoing` | `number` (ms) | `4000` | `>= 0`; `0` turns it off | Heartbeat the client sends. |
| `queue.connections[].connectionTimeout` | `number` (ms) | `10000` | `>= 0`; `0` turns it off | Close a socket whose STOMP connect has not finished in time. At boot this rejects `resolve()`. |
| `queue.connections[].receiptTimeout` | `number` (ms) | `options.receiptTimeout`, else `5000` | `> 0` | Wait for a broker receipt per publish; see [Publishing](02-publishing-messages.md). |
| `queue.connections[].retryDelay` | `number` (ms) | `0` | integer `>= 0` | Base delay for job retry backoff and for the publish retry pipeline; see [Consuming](03-consuming-retries-and-dead-letters.md). |
| `queue.connections[].debug` | `boolean` | `false` | | Log `stompjs` frames at `debug` instead of `trace`. |
| `queue.connections[].defaultQueueChannel` | `string` | `undefined` | STOMP destination | Channel for jobs with no `queue.routing` entry. |
| `queue.connections[].defaultTopicChannel` | `string` | `undefined` | STOMP destination | Channel for events with no `queue.routing` entry. |
| `queue.connections[].defaultQueueDeadLetterChannel` | `string` | `undefined` | STOMP destination | Dead-letter channel when the route has none. |
| `queue.connections[].options` | `object` | `{}` | any `stompjs` `StompConfig` key, plus the keys below | Spread into the `stompjs` config, so it overrides every value above. A `webSocketFactory` function is wrapped, not replaced; see step 3. |
| `queue.connections[].options.emitRetries` | `number` | `3` | integer `>= 0` | Publish retries after the first attempt; see [Publishing](02-publishing-messages.md). |
| `queue.connections[].options.emitReconnectTimeout` | `number` (ms) | `60000` | `>= 0`; `0` waits without a limit | How long a publish attempt that finds the connection down waits for the reconnect; see [Publishing](02-publishing-messages.md). |
| `queue.connections[].options.maxReconnectDelay` | `number` (ms) | `60000` | `> 0` | Upper bound of the wait between two reconnect attempts. A value below `reconnectDelay` is raised to `reconnectDelay`. |
| `queue.connections[].options.prefetch` | `number` | `1` | integer `>= 1` | `activemq.prefetchSize` of every subscription on the connection; see [Consuming](03-consuming-retries-and-dead-letters.md). |
| `queue.connections[].options.virtualTopics` | `boolean` | `false` | `true`, `false` | A named subscription of `/topic/VirtualTopic.<name>` consumes `/queue/Consumer.<subscriptionId>.VirtualTopic.<name>`, and event retries go there; see [Consuming](03-consuming-retries-and-dead-letters.md#virtual-topics). |
| `queue.connections[].options.clientIdSuffix` | `string` | env `QUEUE_INSTANCE_ID` | | Appended to the `client-id` as `<clientId>-<suffix>`; see [Client factory](05-client-factory-and-client-id.md). |

Every `number` (ms) is an integer of at most `2147483647`, the longest Node timer. `null`, which an unset environment variable reads as, is accepted for the optional `string` keys and counts as unset; for every other key it is refused. A key of the entry that is not in the table is logged as a warning, with the nearest known key as a hint, and passed on. A misspelled key inside `options` is not reported, because `options` takes any `stompjs` key.

`port` and `queue` from `IQueueConnectionOptions` are accepted but not read by this transport.

`new StompQueueClient(options)` checks nothing and has no defaults of its own. In code that builds a client itself, pass the entry through `checkOptions(StompQueueClient, options)` from `@spinajs/configuration` first. A factory registered under `StompQueueClient` gets `queue.connections` entries already checked.

Keys from `entry.options` that are reassigned after the client is built have no effect: `debug`, `onConnect`, `onStompError`, `onWebSocketError`, `onWebSocketClose`, `onDisconnect`, `onUnhandledMessage`, and `beforeConnect` when `credentialProvider` is set. An `options.connectHeaders` replaces `login`, `passcode` and `client-id` as a whole.

```ts
// config/queue.ts
export default {
  queue: {
    default: 'activemq',
    connections: [
      {
        service: 'StompQueueClient',
        name: 'activemq',
        host: 'wss://mq.example.com:61619/ws',
        login: 'orders-service',
        password: process.env.ACTIVEMQ_PASSWORD,
        reconnectDelay: 2000,
        connectionTimeout: 15000,
        receiptTimeout: 8000,
        retryDelay: 1000,
        defaultQueueChannel: '/queue/orders',
        defaultTopicChannel: '/topic/orders',
        defaultQueueDeadLetterChannel: '/queue/orders.dlq',
        options: {
          emitRetries: 5,
          splitLargeFrames: true,
          maxWebSocketChunkSize: 8 * 1024,
        },
      },
    ],
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Queue transport | `QueueClient`, selected by class name from `queue.connections[].service`; `@PerInstanceCheck()`, one instance per connection `name` | `StompQueueClient` | `BlackHoleQueueClient` (`@spinajs/queue`), `AmqpQueueClient`, `SqsQueueClient`, your subclass | Register a class `@Injectable(QueueClient)` and name it in `service`; see [Extending the STOMP client](06-extending-the-stomp-client.md) |
| Client factory | the `StompQueueClient` key; a factory, never cached | `client-id` = `clientId ?? <app.name>-<APP_ENV>-<name>`, then `resolve()` | your factory | `DI.register(factory).as(StompQueueClient)` after the package import; see [Client factory](05-client-factory-and-client-id.md) |
| `stompjs` client | `protected createClient(config)` | `new Client(config)` | a fake in tests | Override in a subclass |
| WebSocket | the `STOMP_WEBSOCKET` token; a factory, called once per connect attempt, never cached. Or `protected createWebSocket()`, or `options.webSocketFactory` | `createStompWebSocket`: `new WebSocket(host, protocols)` from `ws` | TLS options, proxy agents, extra handshake headers | Register a factory function with `DI.register(fn).asToken(STOMP_WEBSOCKET)` for every connection, override in a subclass, or pass `options.webSocketFactory` |
| Credentials | `IQueueCredentialsProvider`, DI name from `credentialProvider`; its own lifetime | none | your provider | See [Credential providers](04-credential-providers.md) |
| Logger | `protected Log`, `@Logger('queue')` | the `queue` logger | | Configure `logger.rules` for `queue` |

### WebSocket: TLS and handshake options without a subclass

An `options.webSocketFactory` function is called in place of `createWebSocket()`. Config files are code, so a factory can live there. When several connections need it, register one factory with `DI.register(fn).asToken(STOMP_WEBSOCKET)`, or use a subclass to vary it per client class; see [Extending the STOMP client](06-extending-the-stomp-client.md#websocket-custom-tls-and-handshake-headers).

```ts sample
import WebSocket from 'ws';
import { readFileSync } from 'fs';
import { IStompSocket, Versions } from '@stomp/stompjs';

const host = 'wss://mq.internal.example.com:61619/ws';

// config/queue.ts
export const config = {
  queue: {
    default: 'activemq',
    connections: [
      {
        service: 'StompQueueClient',
        name: 'activemq',
        host,
        login: 'billing',
        password: process.env.ACTIVEMQ_PASSWORD,
        options: {
          webSocketFactory: (): IStompSocket =>
            new WebSocket(host, Versions.default.protocolVersions(), {
              ca: readFileSync('/etc/ssl/internal-ca.pem'),
              headers: { 'X-Gateway-Key': process.env.MQ_GATEWAY_KEY ?? '' },
            }) as unknown as IStompSocket,
        },
      },
    ],
  },
};
```

## Readiness and shutdown

| Member | Returns | Meaning |
| --- | --- | --- |
| `Connected` | `boolean` | `true` while the `stompjs` client is connected. |
| `whenReady(timeoutMs?)` | `Promise<void>` | Resolves at once when connected, else on the next connect. With `timeoutMs`, rejects with `UnexpectedServerError` after that time. Rejects with `UnexpectedServerError` once `dispose()` has started. |
| `ClientId` | `string` | The `client-id` sent to the broker: `clientId`, else `name`, plus `-<options.clientIdSuffix>` or `-<QUEUE_INSTANCE_ID>` when one is set. |
| `Name`, `ServiceName` | `string` | The connection `name`. |
| `dispose()` | `Promise<void>` | Rejects every buffered emit, every pending `whenReady()` and a `resolve()` that has not connected yet with `UnexpectedServerError`, refuses new emits, forgets every tracked subscription, then deactivates the client and waits until its socket has closed. Durable subscriptions stay on the broker. |
| `describeWebSocketError(err)` | `string` | Exported helper: a one-line reason for a WebSocket error event, safe on circular socket objects. |

`describeWebSocketError()` prefers the wrapped error's message and code (`connect ECONNREFUSED 127.0.0.1:61614 ( ECONNREFUSED )`), then the event's message, then `event '<type>'`, then `'unknown error'`. For `ws`'s `closed before the connection was established` it adds a hint that the WebSocket handshake never completed, which points at the URL or the network path rather than the broker.

## Important behaviour

- The first connect fails on its first error. A broker that is down at boot fails `QueueService` resolution; the client is deactivated and does not retry. The one exception is a first socket that closes with no error before `CONNECTED`: it is dialled again on the reconnect backoff, or, with `reconnectDelay: 0`, rejects `resolve()` too. Reconnects after a drop happen only after one successful connect.
- `reconnectDelay: 0` turns auto-reconnect off: after a drop the client stays disconnected, logs `Reconnect is off` at `warn`, and emits buffer forever. At boot, a first socket that closes with no error then rejects `resolve()`.
- The transport, not `stompjs`, reconnects: it hands `stompjs` `reconnectDelay: 0` and restarts the client for every attempt. `dispose()` ends the loop at any point. An extender's `Client.deactivate()` ends it while an attempt is running; between two attempts it is not seen, so use `dispose()`.
- The default heartbeats (4 s both ways) suit ActiveMQ. RabbitMQ Web-STOMP does not support heartbeats over WebSocket; set `heartbeatIncoming` and `heartbeatOutgoing` to `0` there, or the broker drops the connection.
- `@PerInstanceCheck()` matches instances by `name`. Two entries with the same `name` share one instance when built without the factory.
- The shipped factory creates a new client on every resolve. `DI.get(StompQueueClient)` does not return it; get a connection with `QueueService.get(name)`.
- A broker `ERROR` frame at boot rejects `resolve()` with the broker's message. When ActiveMQ refuses a `client-id` already in use, the error says to give each replica a unique `QUEUE_INSTANCE_ID` or `options.clientIdSuffix`. A websocket failure at boot rejects with the `ws` reason and code (`ECONNREFUSED`, `ECONNRESET`, or a connection timeout); the error's cause is an `Error` with that `name`, message and `code`, not the socket event. The cause of an `ERROR`-frame rejection is an `Error` with the broker's message and the frame's text in `body`.
- An entry the options schema refuses, eg. one without `host`, fails the boot with `InvalidConfiguration` before a client exists. A `host` that `ws` cannot open (see step 3; the error names the broker without its userinfo, query or fragment, and nothing is dialled), or a credential provider that throws or is not registered at boot, rejects `resolve()`.
- A websocket factory that throws or does not return a socket (it returns nothing, a non-socket or a promise: an `async` factory is not supported), either an `options.webSocketFactory` or a `createWebSocket()` override, rejects `resolve()` at once before the first connect. The error is `InvalidArgument("Queue connection <name> cannot open a websocket to <broker>: <reason>")`, and the broker's userinfo, query and secret path parts are masked in the reason too. A throw on a later reconnect is logged at `error` the same way, and the attempt fails and the next one follows the backoff.
- `connectionTimeout` is enforced by the transport, not by `stompjs`. The transport reads the value from the built client (an `options.connectionTimeout` or a `createClient()` override counts), sets the client's own to `0`, and arms an unref'd timer right before each socket is opened, where `stompjs` armed its own. A socket that has not connected in time is closed, as before: before the first connect that rejects `resolve()`, later the attempt fails and the next one follows the backoff. The timer is cleared when the first connect settles, on every connect and in `dispose()`. It never keeps a process alive, so a process ends right after `dispose()`, also after a failed boot, a `dispose()` during a reconnect loop or while a socket is still connecting.
- An `options.beforeConnect` is awaited before every connect, called with the `stompjs` client as `this`, so headers it sets on `this.connectHeaders` are sent. One that throws or rejects before the first connect deactivates the client and rejects `resolve()` at once with `InvalidArgument("Queue connection <name>: options.beforeConnect failed: <reason>")`, the broker's userinfo, query and secret path parts masked in the reason. On a later reconnect the failure is logged at `error` the same way and the connect goes ahead. A value that is not a function counts as unset. With a `credentialProvider`, an `options.beforeConnect` is replaced and never runs.
- A `dispose()` before the first connect, also while `beforeConnect` is still running, rejects `resolve()` with `UnexpectedServerError("Queue connection <name> was disposed before it connected")`, and the client never connects. An extender's `Client.deactivate()` during the boot rejects it with `UnexpectedServerError("Queue connection <name> was deactivated before it connected")`. A `resolve()` called after `dispose()` rejects at once with `UnexpectedServerError("Queue connection <name> is disposed")` and builds no client, opens no socket and arms no timer: a disposed connection stays disposed. The DI container never resolves a disposed instance again (it builds a new one), so this concerns code that calls `resolve()` itself. A second `resolve()` builds no second client and returns the first call's outcome: the pending promise to a concurrent caller, a resolved one once connected, also while the client reconnects after a lost connection or after the reconnect loop has ended. A first connect that failed deactivates its client, so a `resolve()` after a failed boot builds a new client and tries again. A `beforeConnect` or a `webSocketFactory` that fails after `dispose()`, or a socket that `dispose()` closes while it is connecting, logs nothing.
- A container shutdown during boot reaches a client the shipped factory is still connecting: until its first connect settles, the factory disposes it when the resolving container emits `di.dispose`, which `DI.dispose()` does. The boot (`DefaultQueueService`, a service with `@AutoinjectService('queue.connections', …)` or `DI.resolve(StompQueueClient, [options])`) then rejects with the same `UnexpectedServerError("Queue connection <name> was disposed before it connected")`, the client never connects after the shutdown, and nothing it opened keeps the process alive. A boot started without a rejection handler gets that error as an unhandled rejection: with `@spinajs/log`'s handlers a `fatal` log and exit code 1. A shutdown through `onShutdown()` of `@spinajs/util` still ends with `process.exit(0)`.
- `stompjs` frames log at `trace` with the `client-id` and connection name; `debug: true` lifts them to `debug` so they show under a typical logger config.

## Best practices

- Give every connection an explicit `connectionTimeout` that fits your network, and run a broker health check before deploys: a broker that is down at boot stops the app.
- Use `wss://` outside a trusted network: `login` and `passcode` travel in the `CONNECT` frame.
- Put credentials in `login` / `password` (or a `credentialProvider`), not in the `host` URL: the log lines and errors print the broker URL without userinfo, query and fragment (`ws://broker:61614/stomp`, a path segment that may be a token as `***`, a value that does not parse as `<not a URL>`), and the `stompjs` frame lines print the `CONNECT` frame with `passcode:***`. The configured `password` and `login`, and the login and passcode a `credentialProvider` or `options.connectHeaders` supplied, are masked as `***` wherever a reason or a frame line quotes them (a broker's `ERROR` frame may echo them), when they are 4 or more characters long and as written: a percent-encoded or base64 form of them is not recognised. A token in another connect header from `options.connectHeaders` still prints at `trace`. A thrown value that cannot be turned into text is reported as `a thrown value that cannot be printed`, and a failing credential provider is logged with its reason, never as the raw error object. In an error's or a log line's reason, besides the broker, userinfo is masked in any `scheme://user:password@host` the reason quotes (a token endpoint quoted by a failing `beforeConnect`, for example), and the query and fragment values of any `scheme://` URL it quotes become `***`; a `user:password@host` without a scheme, or a password with an unencoded `/`, `?` or `#`, is not recognised as userinfo, and its start is not masked (after an unencoded `?` or `#`, the rest is masked as a query or a fragment).
- Await `(queue.get(name) as StompQueueClient).whenReady(timeout)` in readiness probes, not `Connected`, when you need to wait for a reconnect.
- Put broker-specific `stompjs` settings (`splitLargeFrames`, `maxWebSocketChunkSize`, `stompVersions`) in `options`, not in a subclass.

## Patterns and antipatterns

```ts
// Don't: resolve the client yourself. The factory builds a second connection with the same client-id,
// which a broker that enforces unique client ids rejects.
const client = await DI.resolve(StompQueueClient, [{ service: 'StompQueueClient', name: 'activemq', host }]);

// Do: use the connection QueueService already holds
const queue = await DI.resolve(QueueService);
const client = queue.get('activemq') as StompQueueClient;
```

## Examples

### Readiness probe that waits for a reconnect

```ts sample
import '@spinajs/queue-stomp-transport';
import { DI } from '@spinajs/di';
import { QueueService } from '@spinajs/queue';
import { StompQueueClient } from '@spinajs/queue-stomp-transport';

export async function brokerReady(connection = 'activemq'): Promise<{ ready: boolean; reason?: string }> {
  const queue = await DI.resolve(QueueService);
  const client = queue.get(connection);

  if (!(client instanceof StompQueueClient)) {
    return { ready: true };
  }

  try {
    await client.whenReady(3000);
    return { ready: true };
  } catch (err) {
    return { ready: false, reason: (err as Error).message };
  }
}
```

## Related

- [Client factory and client id](05-client-factory-and-client-id.md): what runs in step 2 and how to replace it.
- [Credential providers](04-credential-providers.md): `beforeConnect` from step 5.
- [Extending the STOMP client](06-extending-the-stomp-client.md): `createClient()` and `createWebSocket()` hooks.
- [`@spinajs/configuration`](../configuration/08-config-selected-services.md): how `@AutoinjectService` matches `service` to a class.
- [`@spinajs/queue`](../queue/README.md): `QueueService`, routing and `queue.default`.
