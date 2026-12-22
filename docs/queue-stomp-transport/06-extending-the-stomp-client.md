# Extending the STOMP client

`StompQueueClient` is a `QueueClient` implementation registered in DI. Subclass it to change how the socket is opened, how frames are built, how failures are retried or where dead letters go; every step of the client is a protected method meant to be overridden. Then point a connection at the subclass with its class name in `service`, or swap it in everywhere with a factory.

## How it works

1. **Register the subclass.** Decorate it `@Injectable(QueueClient)` and `@PerInstanceCheck()`. `@Injectable()` registers only the class it decorates, so a subclass without it is invisible to the connection lookup.
2. **Import it before `QueueService` resolves.** The decorator runs when the module is imported. Import the module from your app's entry or bootstrap code.
3. **Select it.** Set `service: '<ClassName>'` on the connection entries that should use it. DI compares `service` with the `name` of every class registered under `QueueClient`.
4. **Build.** The entry is checked against the options schemas of `StompQueueClient` and, when it has one, of the subclass. DI resolves the subclass key with the checked copy as options. With no factory registered under that key, DI calls `new Subclass(entry)` and then `resolve()`, because `StompQueueClient` is an `AsyncService`. Your overrides run in place of the parent's; call `super` to keep the parent's steps.
5. **Use.** `DefaultQueueService` stores the instance under `entry.name` and calls `emit()`, `subscribe()` and `unsubscribe()` on it.

Errors on the way: a `service` with no matching class name throws `ServiceNotFound('Service <name> is not registered in DI container')` when `QueueService` resolves.

```mermaid
sequenceDiagram
  participant App
  participant DI
  participant QS as DefaultQueueService
  participant Sub as MutualTlsStompClient
  App->>App: import './queue/MutualTlsStompClient.js' (@Injectable(QueueClient))
  App->>DI: resolve(QueueService)
  DI->>DI: queue.connections[i].service === 'MutualTlsStompClient'
  DI->>Sub: new MutualTlsStompClient(entry)
  DI->>Sub: resolve() -> createClient() -> createWebSocket() (your override)
  DI-->>QS: Connections.set(entry.name, client)
  QS->>Sub: emit() / subscribe()
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `queue.connections[].service` | `string` | none, required | class name of a `QueueClient` registration | Selects the subclass for this connection. |
| `queue.connections[].<custom key>` | any | from your schema | from your schema | Extra keys reach the instance in `this.Options`. Declare them with `@OptionsSchema`, or each is logged as an unknown key, and type them with an interface that extends `IStompConnectionOptions`; see [the example](#websocket-custom-tls-and-handshake-headers). |

```ts
// config/queue.ts
export default {
  queue: {
    default: 'internal',
    connections: [
      { service: 'StompQueueClient', name: 'public', host: 'ws://activemq:61614/ws' },
      {
        service: 'MutualTlsStompClient',
        name: 'internal',
        host: 'wss://mq.internal.example.com:61619/ws',
        tls: { caFile: '/etc/mq/ca.pem', certFile: '/etc/mq/client.pem', keyFile: '/etc/mq/client.key' },
      },
    ],
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Queue transport | `QueueClient`, selected by class name from `queue.connections[].service`; `@PerInstanceCheck()`, matched by `Options.name` | `StompQueueClient` | `BlackHoleQueueClient` (`@spinajs/queue`), `AmqpQueueClient`, `SqsQueueClient`, your subclass, your own `QueueClient` | Register a class `@Injectable(QueueClient)` and name it in `service` |
| `StompQueueClient` key | a [factory](05-client-factory-and-client-id.md), called on every resolve | builds `StompQueueClient` with a prefixed client id | a factory that builds your subclass | `DI.register(factory).as(StompQueueClient)` to swap the class for every `service: 'StompQueueClient'` entry |

`StompQueueClient` extends `StompConnection`, which owns the `stompjs` client lifecycle and defines `resolve()`, `dispose()`, `createClient()`, `createWebSocket()`, `connectOnce()`, `reconnect()`, `deactivateClient()`, `whenReady()` and `flushReadyWaiters()`; subscriptions, publishing and delivery stay on `StompQueueClient`.

Protected hooks, in the order they run:

| Hook | Runs | Default | Override to |
| --- | --- | --- | --- |
| `buildEmitPipeline()` | once, in a field initializer during construction | exponential retry, `options.emitRetries` attempts | add a circuit breaker, timeout or concurrency limit; see [Publishing](02-publishing-messages.md#publish-pipeline-custom-implementation) |
| `resolve()` (public) | once, at boot | builds the client, installs handlers, connects | log, add metrics, adjust `this.Client` after `super.resolve()` |
| `createClient(config)` | once, in `resolve()` | `new Client(config)` from `@stomp/stompjs` | return a fake for tests, or a client with extra handlers |
| `connectOnce(signal)` | at boot and for every reconnect attempt | activates the client; resolves on the `CONNECTED` frame, rejects on its first failure or when `signal` aborts | log or time each attempt; call `super` |
| `createWebSocket()` | before every connect attempt | calls the factory registered under `STOMP_WEBSOCKET`; the default, `createStompWebSocket`, opens `new WebSocket(host, protocols)` from `ws` | TLS client certificates, proxies, handshake headers |
| `subscriptionKey(channel, subscriptionId?)` | on `subscribe()` | `<channel>#<subscriptionId>` for a named topic subscription, else the channel | share or split broker subscriptions differently |
| `consumerQueueOf(channel, subscriptionId?)` | on `subscribe()` | with `options.virtualTopics`, `/queue/Consumer.<subscriptionId>.VirtualTopic.<name>` for a named subscription of `/topic/VirtualTopic.<name>`, else none | another consumer-queue naming convention |
| `assertSubscribable(channelOrMessage, channels, subscriptionId?)` | on `subscribe()`, before anything is recorded | refuses a bad `subscriptionId` or plain topic under virtual topics, and, for an event class, `onEventFailure: 'retry'` without a consumer queue | add your own boot checks; call `super` |
| `endSubscription(desc, removeDurable)` | on `unsubscribe()`, for a subscription left without handlers | UNSUBSCRIBE; with `removeDurable`, removes a durable subscription by name, or logs that a consumer queue stays | extra cleanup; call `super` |
| `frameIdOf(desc)` | on `applySubscription()` and on `unsubscribe(…, true)` | `<subscriptionId>@<channel>`, or none without a `subscriptionId` | keep it unique per connection: `stompjs` routes MESSAGE frames by it |
| `applySubscription(desc)` | on `subscribe()` while connected, and for every subscription on each connect | `client-individual` ack, prefetch `1`, STOMP id from `frameIdOf()`, ActiveMQ durable name | change subscription headers; it also wires parsing, ack and failure handling, so prefer the hooks below |
| `publishMessage(message)` | on `emit()` and when flushing buffered emits | routing, header mapping, one pipeline run per channel | change the message or headers before `super` |
| `publishWithReceipt(channel, body, headers, message)` | per channel and attempt | receipt watch with `ReceiptTimeout` | stamp headers on every frame; see [Publishing](02-publishing-messages.md#message-to-frame-custom-headers) |
| `ReceiptTimeout` (getter) | per attempt | `receiptTimeout`, else `options.receiptTimeout` | compute it per connection |
| `handleFailedMessage(message, qMessage, desc, err)` | handler rejected | leave a crash unsettled, otherwise `decideDelivery()` | change the error the decision sees; see [Consuming](03-consuming-retries-and-dead-letters.md#failure-policy-custom-implementation) |
| `executeDecision(message, qMessage, desc, decision)` | after every decision | ack, republish to the retry target, or `deadLetter()` | observe or count decisions; call `super` |
| `handleUnparseableMessage(message, desc, err)` | body is not JSON | dead-letter to `defaultQueueDeadLetterChannel` | quarantine elsewhere |
| `deadLetter(message, dlq, headers)` | retries exhausted, a non-retryable error, or a poison body | publish with the decision headers and `x-original-destination`, ack | alert, store, add headers; call `super` |
| `onConnected()` | on each connect, before `flushReadyWaiters()` | replays every subscription, then `flushPendingEmits()` | run your own step on reconnect; call `super` |
| `flushPendingEmits()` | on each connect | publish every buffered emit | add ordering or a buffer limit |
| `flushReadyWaiters()` | on each connect | resolve `whenReady()` callers | |
| `reconnect()` | when a live connection drops | starts the reconnect loop through the `@spinajs/util` retry pipeline, unless one is running; with `reconnectDelay: 0` it only logs that reconnect is off | observe drops; call `super` |
| `onDisposing()` | in `dispose()`, once `Disposing` is set | rejects buffered emits, forgets subscriptions | release your own resources; call `super` |
| `deactivateClient()` | when an attempt fails, before an attempt on a client still active, and in `dispose()` | calls `Client.deactivate()` in the same turn and resolves once every deactivate of the current client has finished | call `Client.deactivate()` in the same turn, not after an `await`: after `dispose()` the transport reads `Client.active` at once |
| `getChannelForMessage(message)`, `getDeadLetterChannelForMessage(message)` (public, from `QueueClient`) | on emit, subscribe and failure | `queue.routing`, then connection defaults | tenant prefixes, computed routes |

Protected state a subclass can read:

| Member | From | Holds |
| --- | --- | --- |
| `Options` | `StompConnection` (public) | The checked connection entry, `IStompConnectionOptions`: defaults filled in, custom keys included |
| `Client` | `StompConnection` (the base of `StompQueueClient`) | The `stompjs` client, set in `resolve()` |
| `Subscriptions` | `StompQueueClient` | Tracked subscriptions by `subscriptionKey()`, each with the handlers of every message class on it, replayed on connect, cleared by `dispose()` |
| `PendingEmits` | `StompQueueClient` | Emits buffered while disconnected |
| `ReadyWaiters` | `StompConnection` | Pending `whenReady()` settlers: called with no argument on connect, with an error on `dispose()` |
| `Attempt` | `StompConnection` | Settles the connect in flight: the boot, or one reconnect attempt |
| `Lifetime` | `StompConnection` | The `AbortController` that `dispose()` aborts; it ends the boot, an attempt and the wait between two attempts |
| `Resolving` | `StompConnection` | The promise the last `resolve()` returned; unless the boot failed, a second `resolve()` returns it instead of building a second client |
| `ConnectWatcher` | `StompConnection` | The unref'd timer that closes a socket whose connect has not finished in `connectionTimeout`; armed before each socket, cleared on connect, when the first connect settles and in `dispose()` |
| `Disposing` | `StompConnection` | `true` once `dispose()` has started |
| `EmitPipeline` | `StompQueueClient` | The pipeline from `buildEmitPipeline()` |
| `Log` | `QueueClient`, `@Logger('queue')` | The `queue` logger |
| `Routing` | `QueueClient`, `@Config('queue.routing')` | The routing table |

### WebSocket: custom TLS and handshake headers

To change socket opening for every STOMP connection without subclassing the client, register a factory function under `STOMP_WEBSOCKET`. It is called with the container and the broker host once per connect attempt and returns the socket:

```ts sample
import * as http from 'node:http';
import * as https from 'node:https';
import { DI } from '@spinajs/di';
import { STOMP_WEBSOCKET, StompWebSocketFactory } from '@spinajs/queue-stomp-transport';
import { IStompSocket, Versions } from '@stomp/stompjs';
import WebSocket from 'ws';

const httpAgent = new http.Agent({ keepAlive: true });
const httpsAgent = new https.Agent({ keepAlive: true });

const withAgent: StompWebSocketFactory = (_container, host) => {
  // ws:// dials through http.request, which refuses an https agent
  const agent = ['wss:', 'https:'].includes(new URL(host).protocol) ? httpsAgent : httpAgent;
  return new WebSocket(host, Versions.default.protocolVersions(), { agent }) as unknown as IStompSocket;
};

DI.register(withAgent).asToken(STOMP_WEBSOCKET);
```

Register an arrow function: `@spinajs/di` constructs a `function` declaration as a class. The host is checked before your factory runs, and a throw or a value that is not a socket fails the connect attempt as it does for the default factory.

An internal broker that requires client certificates. The certificate paths come from a custom `tls` key on the connection entry, so one class serves every connection that needs it. The subclass declares only its own key with `@OptionsSchema`; the keys of `StompQueueClient` stay checked. An entry without `tls.keyFile` fails the boot with `InvalidConfiguration`.

```ts sample
import WebSocket from 'ws';
import { readFileSync } from 'fs';
import { IStompSocket, Versions } from '@stomp/stompjs';
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { QueueClient } from '@spinajs/queue';
import { IStompConnectionOptions, StompQueueClient } from '@spinajs/queue-stomp-transport';

interface MutualTlsConnectionOptions extends IStompConnectionOptions {
  tls: { caFile: string; certFile: string; keyFile: string };
}

@PerInstanceCheck()
@Injectable(QueueClient)
@OptionsSchema({
  type: 'object',
  required: ['tls'],
  properties: {
    tls: {
      type: 'object',
      required: ['caFile', 'certFile', 'keyFile'],
      properties: { caFile: { type: 'string' }, certFile: { type: 'string' }, keyFile: { type: 'string' } },
    },
  },
})
export class MutualTlsStompClient extends StompQueueClient {
  declare public Options: MutualTlsConnectionOptions;

  protected createWebSocket(): IStompSocket {
    const { host, tls, name } = this.Options;

    // files are read on every connect attempt, so rotated certificates are picked up on reconnect
    return new WebSocket(host, Versions.default.protocolVersions(), {
      ca: readFileSync(tls.caFile),
      cert: readFileSync(tls.certFile),
      key: readFileSync(tls.keyFile),
      headers: { 'X-Client-Service': name },
    }) as unknown as IStompSocket;
  }
}
```

### Swap the class for every connection

To use a subclass for every `service: 'StompQueueClient'` entry without editing config, register a factory under the `StompQueueClient` key that builds it. It replaces the shipped factory, so build the client id yourself.

```ts sample
import '@spinajs/queue-stomp-transport';
import { DI, IContainer, Injectable, PerInstanceCheck } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { IQueueConnectionOptions, IQueueMessage, QueueClient } from '@spinajs/queue';
import { StompQueueClient } from '@spinajs/queue-stomp-transport';

@PerInstanceCheck()
@Injectable(QueueClient)
export class MeteredStompClient extends StompQueueClient {
  public Published = 0;

  protected async publishMessage(message: IQueueMessage): Promise<void> {
    await super.publishMessage(message);
    this.Published++;
  }
}

DI.register(async (container: IContainer, options: IQueueConnectionOptions) => {
  const cfg = container.get(Configuration);
  const app = cfg?.get<string>('app.name', 'no-app') ?? 'no-app';
  const env = cfg?.get<string>('process.env.APP_ENV', 'development') ?? 'development';

  const client = new MeteredStompClient({ ...options, clientId: options.clientId ?? `${app}-${env}-${options.name}` });
  await client.resolve();
  return client;
}).as(StompQueueClient);
```

## Important behaviour

- `service` is matched against `class.name`. A minifier that renames classes breaks the lookup; keep class names in production builds.
- Decorate every subclass with `@PerInstanceCheck()` (or `@NewInstance()`). A subclass with no lifetime decorator but with its own property decorator (eg. `@Autoinject` or `@Config`) gets a fresh descriptor whose lifetime is singleton: a second connection with the same subclass then receives the first connection's instance.
- A subclass selected by its own name does not go through the shipped factory: its client id is `clientId ?? name`. See [Factory for a subclass](05-client-factory-and-client-id.md#factory-for-a-subclass).
- `buildEmitPipeline()` runs before the subclass's own field initializers. Use only `this.Options` in it.
- `createClient()` runs in `resolve()` before the handlers are installed; anything you set on the client's `onConnect`, `onStompError`, `onWebSocketError`, `onWebSocketClose`, `onDisconnect`, `onUnhandledMessage` or `debug` there is overwritten. Wrap them after `super.resolve()` instead, keeping the original handler. A `beforeConnect` set there is kept and wrapped like `options.beforeConnect` (a throw before the first connect rejects `resolve()`), unless a `credentialProvider` replaces it. `config.connectionTimeout` holds the configured value; once `createClient()` returns, `resolve()` takes the client's `connectionTimeout` for its own watcher and sets it to `0`, so code that reads `client.connectionTimeout` later sees `0`. Set the timeout through `connectionTimeout` (options) or on the client `createClient()` returns; a value written to `client.connectionTimeout` after `resolve()` is honoured by `stompjs`'s own watcher again, which keeps a process alive for that long after `dispose()`. The client's `reconnectDelay` is taken the same way, as the base of the transport's reconnect backoff, and set to `0`. An `onChangeState` set there is kept and still called.
- `createWebSocket()` is called inside the `stompjs` connect loop. An exception there before the first connect rejects `resolve()` with `InvalidArgument` naming the connection and the broker, with the exception's name and message as the reason and the broker's userinfo, query and secret path parts masked in it. On a reconnect it is logged at `error`, and the attempt fails and the next one follows the backoff. Your own error class does not reach the caller: check options with `@OptionsSchema`.
- A `Client.deactivate()` of your own during the boot rejects `resolve()` with `UnexpectedServerError("Queue connection <name> was deactivated before it connected")`; during a reconnect attempt it ends the loop; between two attempts it is not seen. Use `dispose()` to stop a connection.
- Overriding `subscribe()`, `emit()` or `dispose()` without calling `super` drops reconnect replay, buffering or the rejection of buffered emits.

## Best practices

- Prefer configuration to a hook: the route `backoff` sets the retry delay. Override the narrowest hook: `publishWithReceipt()` before `publishMessage()`, `createWebSocket()` before `createClient()`.
- Call `super` first in `resolve()` and add your logic after it; call `super` last in `deadLetter()` only when your step must run before the message leaves.
- Read custom settings from `this.Options`, typed with an interface that extends `IStompConnectionOptions` and declared with `@OptionsSchema`, so the connection entry stays the one place to configure a connection.
- Name subclasses after what they add (`MutualTlsStompClient`, `AlertingStompClient`) and use them only on the connections that need them.

## Patterns and antipatterns

```ts
// Don't: a subclass without its own @Injectable(QueueClient); `service: 'MyStompClient'` then fails with ServiceNotFound
export class MyStompClient extends StompQueueClient {}

// Do
@PerInstanceCheck()
@Injectable(QueueClient)
export class MyStompClient extends StompQueueClient {}
```

```ts
// Don't: replace the client's handlers in createClient(); resolve() overwrites them
protected createClient(config: StompConfig) {
  const client = super.createClient(config);
  client.onConnect = () => this.Log.info('connected');
  return client;
}

// Do: wrap the installed handler after super.resolve()
public async resolve() {
  await super.resolve();
  const onConnect = this.Client.onConnect;
  this.Client.onConnect = (frame) => {
    onConnect(frame);
    this.Log.info({ clientId: this.ClientId }, 'Reconnected as ${clientId}');
  };
}
```

## Examples

### Test emit headers without a broker

`createClient()` is the seam the package's own unit tests use. This subclass returns an in-memory client that connects at once and confirms every publish, so a test can assert on the frames a job produces. `checkOptions()` fills in the defaults that the configuration would.

```ts sample
import { Client, StompHeaders } from '@stomp/stompjs';
import { DI } from '@spinajs/di';
import { checkOptions, Configuration } from '@spinajs/configuration';
import { IQueueJob, QueueMessageType } from '@spinajs/queue';
import { StompQueueClient } from '@spinajs/queue-stomp-transport';
import { DateTime } from 'luxon';

interface SentFrame {
  destination: string;
  body: string;
  headers: StompHeaders;
}

export class InMemoryStompClient extends StompQueueClient {
  public Sent: SentFrame[] = [];

  protected createClient(): Client {
    const receipts = new Map<string, () => void>();
    // only the members StompQueueClient uses
    const fake: any = {
      connected: false,
      connectHeaders: {},
      activate: () => {
        fake.connected = true;
        fake.onConnect({});
      },
      deactivate: async () => {
        fake.connected = false;
      },
      watchForReceipt: (id: string, done: () => void) => receipts.set(id, done),
      publish: (frame: SentFrame) => {
        this.Sent.push(frame);
        receipts.get(frame.headers.receipt as string)?.();
      },
      subscribe: (destination: string) => ({ id: destination, unsubscribe: () => undefined }),
      unsubscribe: () => undefined,
    };
    return fake as Client;
  }
}

export async function invoiceJobIsPersistentAndCorrelated() {
  await DI.resolve(Configuration);

  const client = new InMemoryStompClient(
    checkOptions(InMemoryStompClient, {
      service: 'InMemoryStompClient',
      name: 'test',
      host: 'ws://unused',
      defaultQueueChannel: '/queue/test',
    }),
  );
  await client.resolve();

  const job: IQueueJob = {
    Name: 'GenerateInvoice',
    Type: QueueMessageType.Job,
    CreatedAt: DateTime.now(),
    Persistent: true,
    Priority: 0,
    RetryCount: 3,
    JobId: 'job-42',
  };
  await client.emit(job);

  const frame = client.Sent[0];
  return frame.destination === '/queue/test' && frame.headers.persistent === 'true' && frame.headers['correlation-id'] === 'job-42';
}
```

## Related

- [STOMP connection](01-stomp-connection.md): the boot flow the hooks run in.
- [Publishing messages](02-publishing-messages.md): `buildEmitPipeline()`, `publishMessage()`, `publishWithReceipt()`.
- [Consuming, retries and dead letters](03-consuming-retries-and-dead-letters.md): `handleFailedMessage()`, `executeDecision()`, `deadLetter()`; the retry delay is the route `backoff`.
- [Client factory and client id](05-client-factory-and-client-id.md): factories for subclasses.
- [`@spinajs/queue`](../queue/README.md): the `QueueClient` contract for a transport written from scratch.
- [`@spinajs/di`](../di/04-lifetimes.md): `@PerInstanceCheck()` and other lifetimes.
