# Keep working through broker restarts

A broker restart, a failover or a dropped load balancer connection should not lose messages or need an app restart. Tune the reconnect backoff, let emits wait for the reconnect, keep consumers on durable subscriptions, and report readiness from the connection itself.

## When to use

- The broker is restarted for upgrades, or fails over to a replica, while your app keeps running.
- A request handler emits jobs or events and must not fail on a short broker outage.
- An orchestrator needs a readiness probe that turns red while the broker is unreachable.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/queue-stomp-transport`
- A connection that booted once: see [Connect to a STOMP broker over WebSocket](01-connect-to-a-stomp-broker.md). Reconnects start only after the first successful connect.

## Steps

1. Set the reconnect and publish timings on the connection. `reconnectDelay` is the base of an exponential backoff, `options.maxReconnectDelay` its cap. `options.emitReconnectTimeout` is how long one publish attempt waits for the reconnect, and `options.emitRetries` how many more attempts it gets.
2. Consume events durably under a stable `subscriptionId`, and emit the ones that must survive a broker restart with `Persistent: true`.
3. Serve readiness from `whenReady(timeoutMs)`, which resolves when connected and waits for the next connect otherwise.

```ts sample
import '@spinajs/queue-stomp-transport';
import { DI } from '@spinajs/di';
import { Event, QueueEvent, QueueService } from '@spinajs/queue';
import { StompQueueClient } from '@spinajs/queue-stomp-transport';

// config/queue.ts
export const config = {
  queue: {
    default: 'broker',
    routing: {
      OrderShipped: '/topic/orders.shipped',
    },
    connections: [
      {
        service: 'StompQueueClient',
        name: 'broker',
        host: 'ws://activemq.internal.example.com:61614/ws',
        login: 'shipping',
        password: process.env.MQ_PASSWORD,
        reconnectDelay: 1000,
        receiptTimeout: 8000,
        options: {
          maxReconnectDelay: 30_000,
          emitRetries: 5,
          emitReconnectTimeout: 120_000,
        },
      },
    ],
  },
};

@Event({ durable: true })
export class OrderShipped extends QueueEvent {
  public OrderId: string;
  public Carrier: string;
}

export async function startCustomerNotifier(notify: (orderId: string, carrier: string) => Promise<void>) {
  const queue = await DI.resolve(QueueService);

  // the broker stores OrderShipped for 'customer-notifier' while this process is disconnected
  await queue.consume<OrderShipped>(OrderShipped, (e) => notify(e.OrderId, e.Carrier), 'customer-notifier');
}

export async function announceShipment(orderId: string, carrier: string) {
  // resolves on the broker's receipt; while disconnected it waits for the reconnect
  await OrderShipped.emit({ OrderId: orderId, Carrier: carrier, Persistent: true });
}

export async function readiness(): Promise<{ ready: boolean; reason?: string }> {
  const queue = await DI.resolve(QueueService);
  const broker = queue.get('broker');

  if (!(broker instanceof StompQueueClient)) {
    return { ready: true };
  }

  try {
    await broker.whenReady(3000);
    return { ready: true };
  } catch (err) {
    return { ready: false, reason: (err as Error).message };
  }
}
```

## How it works

What happens when the broker goes away and comes back:

1. The socket closes. The transport logs `STOMP websocket closed ( code: 1006 ) ...` at `warn` and starts its reconnect loop, unless `reconnectDelay` is `0`.
2. The first attempt starts at once, unless the connection had lived less than `reconnectDelay`; then it waits one backoff first. Each failed attempt waits `reconnectDelay * 2^(n-1)`, ±50 % jitter, at most `options.maxReconnectDelay`, and is logged at `warn` as `Reconnect attempt <n> to <broker> failed: <reason>, next attempt in <delay>ms`, where the reason carries the socket error, eg. `ECONNREFUSED`. The loop never gives up; only `dispose()` ends it.
3. An `emit()` while disconnected waits in `whenReady(options.emitReconnectTimeout)`, once for each attempt. A publish that was in flight when the socket dropped fails its attempt, and the next attempt waits the same way. When the attempts run out, `emit()` rejects.
4. On every connect, `onConnect` replays all tracked subscriptions, because `stompjs` does not restore them, and releases waiting emits and `whenReady()` callers.
5. Messages a consumer had received but not acked are delivered again by the broker. Events stored for a durable subscription arrive after the replay.

Every log line and error prints the broker URL without userinfo, query or fragment, and masks the configured credentials, so the reconnect noise is safe to ship to a log service. Details: [STOMP connection](../01-stomp-connection.md#important-behaviour) and [Publishing messages](../02-publishing-messages.md).

## Variations

- **Fail fast instead of waiting.** In a request handler that must answer quickly, call `await broker.whenReady(2000)` before `emit()` and answer `503` when it rejects. The emit itself waits `options.emitReconnectTimeout` for each of its attempts.
- **Faster dead-connection detection.** Lower `heartbeatIncoming` and `heartbeatOutgoing` (default 4000 ms each). A missed heartbeat closes the socket, which starts step 1.
- **No automatic reconnect.** `reconnectDelay: 0` keeps the connection down after a drop and logs `Reconnect is off`. Use it only when a supervisor restarts the process.
- **Graceful shutdown.** `DI.dispose()` disposes the connections `QueueService` resolved: it waits up to `shutdownTimeout` for running handlers, waiting emits and pending `whenReady()` calls reject with `UnexpectedServerError`, and durable subscriptions stay on the broker.

## Pitfalls

- **A long outage fails emits.** With the config above an `emit()` waits `(emitRetries + 1) × emitReconnectTimeout`, then rejects. Every message that waits is held in memory. For work that must survive the outage use the [outbox](../../queue/10-outbox.md).
- **Waiting emits are sent concurrently.** Their order on the broker is not guaranteed.
- **Default events are not persistent.** The broker loses them on restart, and a non-durable subscriber misses those emitted while it is disconnected. Emit with `Persistent: true` and consume durably, or send a job.
- **Durable subscriptions belong to a client id.** Keep `app.name`, `APP_ENV`, the connection `name` and `QUEUE_INSTANCE_ID` stable, or a restart creates a new subscription and the old one keeps collecting messages. Each replica has its own client id, so each gets its own copy of a durable topic event; to share one copy between replicas, use [virtual topics](03-retry-events-per-subscriber.md).
- **`Connected` is not a readiness check.** It is a snapshot and does not wait for the reconnect in progress; `whenReady(timeoutMs)` does.
- **The first connect is not retried.** A broker that is down at boot fails `QueueService` resolution; the backoff applies only after one successful connect.

## See also

- [STOMP connection](../01-stomp-connection.md)
- [Publishing messages](../02-publishing-messages.md)
- [Consuming, retries and dead letters](../03-consuming-retries-and-dead-letters.md)
- [Notify several services with one event](../../queue/recipes/02-broadcast-an-event.md)
