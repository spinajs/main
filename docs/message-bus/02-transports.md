# Transports

A `MessageTransport` carries messages between the processes of an application. The bus owns the retry, the gaps and the end; the transport sends and listens.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `messageBus.transport` | string | none | Class name of a registered `MessageTransport` | The transport to use |

Without the key the bus takes the only registered transport that leaves the process. With none, it takes `InProcessTransport`, and messages stay in the process. With two or more, set the key: the application does not start without it, also when it never publishes. A name that is not registered stops the start as well. The error lists the registered transports.

The check runs when the bus is created. `MessageBusBootstrapper` creates it with the configuration, so import every transport in the entry file, before `DI.resolve(Configuration)`. The `spinajs` bin does not run that file: list a module that imports the transport in `system.cli.imports` too, or every command stops. In an application that does not [run the bootstrappers](../di/10-service-lifecycle.md#who-runs-bootstrappers) the first service that uses the bus fails instead.

```ts
export default {
  messageBus: { transport: 'WorkerTransport' },
};
```

## Shipped transports

Importing the package registers its transport.

| Transport | Package | Other processes hear a message | Inside a transaction | After a broken connection |
| --- | --- | --- | --- | --- |
| `InProcessTransport` | `@spinajs/message-bus` | never | sent to nobody | nothing to lose |
| [`DbMessageTransport`](../cache-orm/03-tag-log.md#messages-of-the-message-bus) | `@spinajs/cache-orm` | at their next poll, `cache.orm.tagLog.pollMs` (1 second) | saved with the transaction on its connection, gone after a rollback | the process reads the messages it has not read yet; no gap |
| [`RedisMessageTransport`](../cache-redis/02-message-transport.md) | `@spinajs/cache-redis` | within milliseconds | sent at once, a rollback does not take it back | the messages sent meanwhile are lost; the process gets a [gap](01-publish-and-listen.md#gaps) and starts fresh |

With both packages installed, name `DbMessageTransport` when the application has `@Cacheable` models: the message of a write is then saved in the transaction of the write. Without such models, name `RedisMessageTransport`.

`DbMessageTransport` needs the table `cache_tag_log`. Without it a message stays in its process, with one warning. A message can also be missed, without a gap, when its transaction stays open longer than `cache.orm.tagLog.lagWindowMs` (30 seconds) after the publish.

## Services and extension points

| Service | DI token and lifetime | Default implementation | How to replace or extend |
| --- | --- | --- | --- |
| Transport | `MessageTransport`, singleton | `InProcessTransport` | Extend it and register with `@Injectable(MessageTransport)` |

| Method | What it has to do |
| --- | --- |
| `send(message)` | Give `{ origin, tags }` to every process, or reject |
| `listen(receive, gap)` | Call `receive` for each message. Resolve with the function that stops listening once messages arrive. Reject when it cannot listen: the bus calls it again after 5 seconds |
| `afterCommit(work)` | Only for a transport that writes in a transaction: run `work` after the commit. The default does nothing |

### A transport for worker threads

Each worker thread boots its own application. This transport connects the threads of one process:

```ts sample title="src/worker-transport.ts"
import { BroadcastChannel } from 'node:worker_threads';
import { Injectable, Singleton } from '@spinajs/di';
import { MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';

@Singleton()
@Injectable(MessageTransport)
export class WorkerTransport extends MessageTransport {
  private readonly channel = new BroadcastChannel('message-bus');

  constructor() {
    super();
    // An open channel would otherwise keep the thread alive after its work is done.
    this.channel.unref();
  }

  public async send(message: BusEnvelope): Promise<void> {
    this.channel.postMessage(message);
  }

  public async listen(receive: (message: BusEnvelope) => void): Promise<() => void> {
    const onMessage = (event: Event): void => receive((event as MessageEvent<BusEnvelope>).data);
    this.channel.addEventListener('message', onMessage);
    return () => this.channel.removeEventListener('message', onMessage);
  }

  public override async dispose(): Promise<void> {
    this.channel.close();
    await super.dispose();
  }
}
```

Import the file in every thread before the configuration is resolved.

## Important behaviour

- **Call `gap` whenever messages may be lost,** for example after a reconnect. Without it a process keeps old values and nobody knows.
- **A message of `DbMessageTransport` belongs to the transaction that is open on its connection,** `cache.orm.tagLog.connection`, also when the change itself is on another one. A rollback there takes the message back. When the message cannot be written, `publish` rejects; on PostgreSQL the transaction is lost then, and its commit throws although the caller caught the error, while SQLite commits it without the message. Publish after the commit to avoid both.
- **The message may come back to its sender.** The bus drops it by `origin`.
- **Ignore fields you do not know, and pass the message on as it is.** During a deployment an older and a newer version talk to each other.
- **`send` and `listen` can be called without each other.** A process that only publishes never listens.
- **The transport starts outside the async context of its first user,** so a timer or a socket does not keep a transaction or a request.

## Related

- [Publish and listen](01-publish-and-listen.md): what the listeners get.
- [Test two processes in one test](recipes/01-test-two-processes.md): the fake transport.
