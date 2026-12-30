# AMQP connection

Each `queue.connections` entry with `service: 'AmqpQueueClient'` becomes one `AmqpQueueClient`, holding one amqplib connection and two channels. This page covers the connection config, how the connect target is built, TLS and socket options, reconnects and shutdown.

## How it works

1. **Selection.** `DefaultQueueService` (`@spinajs/queue`) injects `queue.connections` with `@AutoinjectService('queue.connections', QueueClient)`. For each entry DI finds the `QueueClient` registration whose class name equals `service`, here `AmqpQueueClient`, and checks the entry against the [options schema](../configuration/06-schema-validation.md#options-schemas) of that class: the client gets a copy with the defaults below filled in.
2. **Build.** DI creates `AmqpQueueClient` with the entry as the option, one instance for each connection `name`, and awaits `resolve()`, which connects.
3. **Target.** `connect()` clears the per-connection assert caches and calls `buildConnectionTarget()`, which turns `host`, `port`, `login`, `password` and the vhost into an amqplib `Options.Connect` object, or rejects a `host` URL it cannot dial with `InvalidArgument`. See [Connect target](#connect-target).
4. **Connect.** `createConnection(target, socketOptions)` calls `amqp.connect()`. `socketOptions` is `{ clientProperties: { connection_name: ClientId }, ...options }`. Any failure becomes `UnexpectedServerError('Cannot connect to AMQP queue server at <broker>')`, `<broker>` as in [Logged broker address](#logged-broker-address); its cause holds only the client error's `name`, `code` and redacted message.
5. **Listeners.** The client logs connection `error` events and calls `onConnectionLost()` on `close`.
6. **Channels.** It opens a confirm channel for publishing (`PublishChannel`) and a plain channel for consuming (`ConsumeChannel`), gives both `error` and `close` listeners (`watchChannel()`), then sets `prefetch(options.prefetch)` on the consume channel.
7. **Ready.** `replaySubscriptions()` restarts every known consumer. Then `IsConnected` turns `true` and every `emit()` that waits for the connection goes on. When opening the channels or replaying a consumer fails, or the connection drops meanwhile, the connection is closed and the error is rethrown.
8. **Store.** `DefaultQueueService` keeps the client in its `Connections` map under the entry `name`.

The first connect has no retry. When it fails, `resolve()` rejects and `QueueService` does not resolve.

```mermaid
sequenceDiagram
  participant QS as DefaultQueueService
  participant DI
  participant C as AmqpQueueClient
  participant B as RabbitMQ
  QS->>DI: @AutoinjectService('queue.connections', QueueClient)
  DI->>DI: entry.service === 'AmqpQueueClient'
  DI->>C: new AmqpQueueClient(entry)
  DI->>C: resolve()
  C->>C: buildConnectionTarget()
  C->>B: createConnection(target, socketOptions)
  C->>B: createConfirmChannel(), createChannel(), prefetch(n)
  C->>C: replaySubscriptions(), release waiting emits
  DI-->>QS: client, stored under entry.name
```

### Reconnect

1. The broker or network closes the connection; amqplib emits `close`. A channel closed by the broker takes the same path: `onChannelLost()` closes the connection and calls `onConnectionLost()`.
2. `onConnectionLost()` sets `IsConnected` to `false` and starts `redial()`. It does nothing when already disconnected. While `dispose()` waits for handlers a drop starts no reconnect, and an emit of such a handler is refused.
3. `redial()` waits about `reconnectDelay` ms (default `5000`) and calls `connect()`.
4. While that fails, it tries again without a limit on the number of attempts. The wait doubles after each one and is varied at random between 0.5 and 1.5 times, so that many apps do not return to one broker together. It is cut at `options.maxReconnectDelay` (default `60000`) after that, so the waits at the maximum are all equal. Each wait logs a warning with the error of the last attempt and the time to the next.
5. On success, consumers are recreated and waiting emits are published.

### Dispose

1. When the connection is down it stops the reconnect and rejects the emits that wait for it with `UnexpectedServerError`. It forgets all subscriptions. A delivery that still arrives is requeued.
2. When handlers are running it cancels the consumers and waits, at most `shutdownTimeout` ms, until each handler has ended and its message is acked, or its retry copy or dead letter is published. A running handler can still emit on the same connection; another connection that has no running handler is closed by then, and an emit to it fails. With `shutdownTimeout: 0` it does not wait.
3. It closes the publish channel, which lets the broker confirm what is on its way, and then rejects every emit that still waits for its next attempt. It closes the other channel and the connection (errors are logged as warnings), and `IsConnected` is `false`. The broker delivers the messages of handlers that did not end in time again; a warning says how many there are. Such a handler keeps running, and its ack is lost.

`DefaultQueueService.dispose()` calls it for every connection, all at the same time, and the container for every client it built. A second call returns the promise of the first. The time adds to `http.shutdownTimeout`. Keep the sum below the time after which your platform kills the process (by default 10 s for `docker stop`, 30 s for Kubernetes), or lower `shutdownTimeout`. A handler that awaits `dispose()` of its own connection, eg. through `DI.dispose()`, waits for itself until the limit.

The container disposes in reverse order of resolution, and `consume()` of a job resolves the `Orm`. A worker that runs jobs resolves the `Orm` before the `QueueService`, so that the database is still there while the last jobs end.

A connection that is still opening when `dispose()` runs, on the first connect or on a reconnect, is closed as soon as it opens (a close error is logged as a warning), and a pending `resolve()` rejects with `UnexpectedServerError('Queue connection <name> was disposed before it connected')`. A `resolve()` called after `dispose()` rejects at once with `UnexpectedServerError('Queue connection <name> is disposed')` and opens no connection.

A second `resolve()` while the connection is open, opening, or waiting to reconnect returns the first call's outcome and opens no second connection; after a failed first connect it tries again.

## Connect target

`buildConnectionTarget()` always passes an object to amqplib, never a URL string, so `login` and `password` apply to a URL host too.

| `host` value | `protocol` | `hostname` | `port` | `username` / `password` | `vhost` | Tuning |
| --- | --- | --- | --- | --- | --- | --- |
| unset | `amqp` | `localhost` | `port ?? 5672` | `login` / `password` | `options.vhost ?? '/'` | `options.heartbeat`, `.frameMax`, `.locale` |
| plain name or IP address, eg. `rabbitmq.internal`, `10.0.0.5`, `::1` | `amqp` | the value | `port ?? 5672` | `login` / `password` | `options.vhost ?? '/'` | `options.heartbeat`, `.frameMax`, `.locale` |
| URL, eg. `amqps://user:pass@broker:5671/prod?heartbeat=30` | URL scheme | URL host, IPv6 brackets removed | URL port, else `port`, else `5671` for `amqps` and `5672` otherwise | URL credentials, URL-decoded, when the URL has either; else `login` / `password` | URL path without the leading `/`, kept percent-encoded; `/` when empty | `heartbeat`, `frameMax`, `locale` from the query string, else from `options` |

A `host` with `://` that `new URL()` rejects, or whose URL has an `@` after the host, is not dialled: `resolve()` rejects at once with `InvalidArgument('Queue connection <name> has a host that is not a URL: <not a URL>')`, before any connect or lookup, and nothing is retried. Dialled, the whole value or a piece of its userinfo would have gone to the resolver as the host name. The usual cause is an unencoded `/`, `?` or `#` in the user name or password, or an `@` in the vhost or query: write them percent-encoded (`%2F`, `%3F`, `%23`, `%40`; `amqp://user:pa%2Fss@broker`), or set `login` / `password`.

A `host` without `://` that is not a host name or an IP address is refused the same way with `InvalidArgument('Queue connection <name> has a host that is not a host name: <not a URL>; <hint>')`: dialled, the whole value would have gone to the resolver as the host name. One with an `@` (`user:password@broker`) gets the hint to write it as `amqp://user:password@broker/vhost` or to set `login` / `password`; one with a `:`, `/`, `\`, `?`, `#` or whitespace (`broker:5672`, `[::1]`, `broker/prod`) the hint to put the port in `port`, the vhost in `options.vhost`, or to write an `amqp://` URL. An IPv6 address is written without brackets (`::1`).

When neither `username` nor `password` reaches amqplib, amqplib logs in as `guest` / `guest`. When only one does, the other is sent empty: a `login` without a `password` does not fall back to `guest`.

### Logged broker address

The `Connecting to AMQP queue at ...` line (`info`, on every connect and reconnect) and the connect error print the broker without credentials and query: a URL `host` as scheme, host, port and vhost (`amqps://user:pass@broker:5671/prod?heartbeat=30` prints `amqps://broker:5671/prod`), a value that `new URL()` rejects as `<not a URL>`, and any other `host` as `amqp://<host>:<port>/<options.vhost>`. The vhost is printed as the URL carries it (`/%2F` for the default vhost written encoded); a URL with an `@` after the host (an unencoded `/`, `?` or `#` in the password, or an `@` in the vhost or query: write it `%40`) prints as `<not a URL>`, and the refusal's message adds that hint. Prefer `login` / `password` over credentials in the URL. In an error's message, besides the broker, userinfo is masked in any `scheme://user:password@host` the message quotes, and the query and fragment values of any `scheme://` URL it quotes become `***`; a `user:password@host` without a scheme, or a password with an unencoded `/`, `?` or `#`, is not recognised as userinfo, and its start is not masked (after an unencoded `?` or `#`, the rest is masked as a query or a fragment).

## Configuration

Keys of one entry in `queue.connections`. `queue`, `credentialProvider`, `heartbeatIncoming`, `heartbeatOutgoing`, `connectionTimeout` and `debug` are accepted and ignored by this transport.

An entry with a missing `name`, or a value of the wrong type or out of range, is refused before anything connects: `InvalidConfiguration` names the path, the connection and the key, never the value. Text from an environment variable is converted (`port: process.env.RABBIT_PORT`), and an unset variable or `null` counts as an absent key. Any other key directly on the entry is passed on with a warning and the nearest known key as a hint. A key inside `options` gets no such warning, because every Node socket option is legal there: check the spelling of `options.prefetch` yourself.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `queue.connections[].service` | `string` | none, required | `AmqpQueueClient` or the class name of a subclass | Selects the transport class. |
| `queue.connections[].name` | `string` | none, required | not empty, unique per app | Connection name used by `queue.default`, routing `connection` and `QueueService.get()`. Also the last part of the broker connection name. |
| `queue.connections[].host` | `string` | `localhost` | host name, or `amqp://` / `amqps://` URL | Broker address; see [Connect target](#connect-target). |
| `queue.connections[].port` | `number` | `5672` (`5671` for an `amqps` URL) | integer `1`..`65535` | Used when the `host` URL has no port, or `host` is not a URL. |
| `queue.connections[].login` | `string` | none (amqplib uses `guest`) | | User name, unless the `host` URL carries credentials. |
| `queue.connections[].password` | `string` | none (amqplib uses `guest`) | | Password, unless the `host` URL carries credentials. |
| `queue.connections[].clientId` | `string` | `<app.name>-<APP_ENV>-<name>` | | Broker connection name. Two processes with the same `app.name`, `APP_ENV` and `name` get the same one; RabbitMQ accepts that. Override `buildClientId()` in a [subclass](05-extending-the-amqp-client.md) to build it another way. |
| `queue.connections[].reconnectDelay` | `number` (ms) | `5000` | integer `0`..`2147483647` | Delay before the first reconnect attempt, doubled for each further one. `0` starts at 1 ms. |
| `queue.connections[].shutdownTimeout` | `number` (ms) | `10000` | integer `0`..`2147483647` | How long `dispose()` waits for running handlers; `0` does not wait. See [Dispose](#dispose). |
| `queue.connections[].options` | `object` | `{}` | | Spread into the amqplib socket options; also holds the transport keys below. |
| `queue.connections[].options.vhost` | `string` | `/` | vhost name | Virtual host when `host` is not a URL. Ignored for a URL host. |
| `queue.connections[].options.maxReconnectDelay` | `number` (ms) | `60000` | integer `1`..`2147483647` | Longest wait between two reconnect attempts. A value below `reconnectDelay` counts as `reconnectDelay`. |
| `queue.connections[].options.heartbeat` | `number` (s) | none (heartbeats off) | integer `0`..`65535` | Heartbeat interval negotiated with the broker. A `?heartbeat=` in a URL `host` wins. `options.frameMax` and `options.locale` work the same way. |
| `queue.connections[].options.ca`, `.cert`, `.key`, `.passphrase`, `.servername`, `.rejectUnauthorized` | Node TLS options | | | Passed to `tls.connect()` for an `amqps` URL. |
| `queue.connections[].options.timeout` | `number` (ms) | none | integer `>= 0` | Socket connect timeout, applied by amqplib. |
| `queue.connections[].options.noDelay`, `.keepAlive`, `.keepAliveDelay` | `boolean` / `number` | `false` / `false` / `0` | | TCP socket settings, applied by amqplib. |
| `queue.connections[].options.credentials` | amqplib credentials | `PLAIN` from username / password | `credentials.external()`, `credentials.amqplain(...)` | SASL mechanism; overrides `login` / `password`. Use `external()` for client-certificate login. |
| `queue.connections[].options.clientProperties` | `object` | `{ connection_name: ClientId }` | | Replaces the whole default, so set `connection_name` yourself when you set this. |

Transport keys read from `options` (prefetch, topic prefix, emit retries) are on [Channel topology](02-channel-topology.md#configuration) and [Publishing](03-publishing.md#configuration).

```ts
// config/queue.ts
export default {
  queue: {
    default: 'rabbit',
    connections: [
      {
        service: 'AmqpQueueClient',
        name: 'rabbit',
        host: 'amqps://rabbitmq.internal:5671/billing?heartbeat=30',
        login: 'billing',
        password: process.env.RABBIT_PASSWORD,
        reconnectDelay: 2000,
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
        options: {
          ca: [process.env.RABBIT_CA_PEM],
          servername: 'rabbitmq.internal',
        },
      },
    ],
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Socket connection | `protected createConnection(url, socketOptions): Promise<ChannelModel>` | `amqp.connect(url, socketOptions)` | a fake connection in tests, failover over several nodes | Override in a subclass |
| Connect target | `protected buildConnectionTarget(): Options.Connect` | the table in [Connect target](#connect-target) | | Override; call `super.buildConnectionTarget()` and change fields |
| Target from discrete fields | `protected connectOptionsFromFields(hostname): Options.Connect` | `protocol`, `hostname`, `port`, `username`, `password`, `vhost`, plus `heartbeat`, `frameMax`, `locale` from `options` | | Override to add a secret lookup |
| Channel listeners | `protected watchChannel(channel)`, `protected onChannelLost(channel)` | log `error`; reconnect on an unexpected `close` | | Override, eg. to reopen only the lost channel |
| Reconnect delay | `protected get ReconnectDelay(): number` | `reconnectDelay` | | Override the getter |
| Reconnect policy | `protected buildReconnectPipeline(): ResiliencePipeline<void>`, `protected onConnectionLost()` | exponential backoff with jitter, without a limit on the attempts | | Override, eg. to stop after N attempts; emits are refused at once from then on |
| Connect sequence | `protected connect()` | steps 3 to 7 above | | Override and call `super.connect()`, eg. to declare extra topology after each (re)connect |

### Socket connection: custom implementation

Override `createConnection()` to change how the socket is opened. The sample connects to the first reachable node of a RabbitMQ cluster, read from a custom `options.nodes` key.

```ts sample
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, NewInstance } from '@spinajs/di';
import { QueueClient } from '@spinajs/queue';
import { AmqpQueueClient } from '@spinajs/queue-amqp-transport';
import { connect, ChannelModel, Options } from 'amqplib';

@NewInstance()
@Injectable(QueueClient)
@OptionsSchema({
  type: 'object',
  properties: { options: { type: 'object', default: {}, properties: { nodes: { type: 'array', items: { type: 'string' }, default: [] } } } },
})
export class ClusterAmqpQueueClient extends AmqpQueueClient {
  protected async createConnection(target: string | Options.Connect, socketOptions: Record<string, unknown>): Promise<ChannelModel> {
    const nodes = this.Options.options.nodes as string[];
    if (typeof target === 'string' || nodes.length === 0) {
      return super.createConnection(target, socketOptions);
    }

    let lastError: unknown;
    for (const hostname of nodes) {
      try {
        return await connect({ ...target, hostname }, { ...socketOptions, servername: hostname });
      } catch (err) {
        lastError = err;
        this.Log.warn({ node: hostname }, 'RabbitMQ node ${node} is not reachable, trying the next one');
      }
    }

    throw lastError;
  }
}

// config/queue.ts
export const config = {
  queue: {
    default: 'rabbit',
    connections: [
      {
        service: 'ClusterAmqpQueueClient',
        name: 'rabbit',
        login: 'orders',
        password: process.env.RABBIT_PASSWORD,
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
        options: {
          nodes: ['rabbit-1.internal', 'rabbit-2.internal', 'rabbit-3.internal'],
          heartbeat: 15,
        },
      },
    ],
  },
};
```

Import the module that declares the class before `QueueService` resolves; see [Extending the AMQP client](05-extending-the-amqp-client.md).

## Important behaviour

- Heartbeats are off unless `options.heartbeat` (seconds) or `?heartbeat=<seconds>` in a URL `host` is set; the URL value wins. The STOMP-style `heartbeatIncoming` / `heartbeatOutgoing` keys are not used.
- Credentials embedded in a URL `host` win over `login` and `password`, even when only one of user or password is in the URL.
- For a URL `host`, the vhost comes from the URL path. `options.vhost` is ignored.
- TLS needs an `amqps://` URL `host`. A plain host name always connects with `protocol: 'amqp'`, so TLS options under `options` have no effect there.
- The whole `options` object is also passed as amqplib socket options, transport keys such as `prefetch` included. Node ignores the keys it does not know.
- The first connect fails fast; only later drops are retried. Start the broker before the app, or catch the boot error.
- A channel closed by the broker (eg. `PRECONDITION_FAILED` when a queue is re-declared with other arguments) is logged and triggers a full reconnect, which rebuilds both channels and replays the consumers. When the cause persists, every reconnect attempt fails the same way and is retried with the same growing delay.
- After `dispose()` the client does not reconnect and cannot be reused: its `resolve()` rejects. The next resolve of the same `name` through the container builds a new client.

## Best practices

- Use an `amqps://` URL with `options.ca` in production; a plain `amqp://` host sends credentials in clear text.
- Give each app a distinct `app.name`. The broker management UI then shows `<app>-<env>-<connection>` for each connection.
- Set `options.heartbeat` (or `?heartbeat=` in the `host` URL) so dead TCP connections are detected and the reconnect starts.
- Prefer `login` and `password` over credentials in the `host` URL. The logs print the broker without them (see [Logged broker address](#logged-broker-address)), but the URL still sits in every config file and environment dump that holds it.

## Patterns and antipatterns

```ts
// Don't: the STOMP-style heartbeat keys are ignored by this transport, heartbeats stay off
{ service: 'AmqpQueueClient', name: 'rabbit', host: 'rabbitmq.internal', heartbeatIncoming: 30000, heartbeatOutgoing: 30000 }

// Do: set the AMQP heartbeat, in seconds
{ service: 'AmqpQueueClient', name: 'rabbit', host: 'rabbitmq.internal', options: { heartbeat: 30 } }
```

```ts
// Don't: the password sits in the URL, in every config file and environment dump that holds it
{ service: 'AmqpQueueClient', name: 'rabbit', host: 'amqp://app:s3cret@rabbitmq.internal' }

// Do: keep the URL free of secrets
{ service: 'AmqpQueueClient', name: 'rabbit', host: 'amqp://rabbitmq.internal', login: 'app', password: process.env.RABBIT_PASSWORD }
```

## Examples

### Log in with a client certificate

```ts sample
import { readFileSync } from 'node:fs';
import { credentials } from 'amqplib';

// config/queue.ts
export const config = {
  queue: {
    default: 'rabbit',
    connections: [
      {
        service: 'AmqpQueueClient',
        name: 'rabbit',
        host: 'amqps://rabbitmq.internal:5671/payments',
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
        options: {
          ca: [readFileSync('/etc/rabbitmq/ca.pem')],
          cert: readFileSync('/etc/payments/client.pem'),
          key: readFileSync('/etc/payments/client.key'),
          credentials: credentials.external(),
        },
      },
    ],
  },
};
```

### Use a client without `QueueService`

`DI.resolve(AmqpQueueClient, [entry])` returns a connected client. Use it for raw channels, eg. a monitoring tool. The client has no defaults of its own, so pass the entry through `checkOptions()`. A second call with the same `name` returns the same client, whatever else the entry says, and the container disposes it.

```ts sample
import '@spinajs/queue-amqp-transport';
import { checkOptions } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { IQueueMessage } from '@spinajs/queue';
import { AmqpQueueClient } from '@spinajs/queue-amqp-transport';

export async function watchAuditTrail() {
  const client = await DI.resolve(AmqpQueueClient, [
    checkOptions(AmqpQueueClient, {
      service: 'AmqpQueueClient',
      name: 'audit-watcher',
      host: 'amqp://rabbitmq.internal',
      login: 'monitor',
      password: process.env.RABBIT_PASSWORD,
      defaultTopicChannel: '/topic/default',
      defaultQueueChannel: '/queue/default',
    }),
  ]);

  await client.subscribe('/topic/audit', async (message: IQueueMessage) => {
    console.log(`${message.Name} at ${String(message.CreatedAt)}`);
  });

  return client;
}
```

## Related

- [Channel topology](02-channel-topology.md): what the client declares once connected.
- [Extending the AMQP client](05-extending-the-amqp-client.md): registering and selecting a subclass.
- [`@spinajs/queue`](../queue/README.md): `queue.connections`, `queue.default` and `QueueService`.
