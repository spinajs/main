# Drop stale permission decisions on every node

Each process caches authorization decisions. When an admin revokes a role on node A, node A drops its cached "allowed" at once, but nodes B and C keep serving it until it expires. `QueueChangeBus` sends every authorization change over your message broker, so every node drops the affected decisions within a broker round trip.

## When to use

- The app runs on more than one process or container behind a load balancer, with one `@spinajs/queue` broker.
- A revoked role, a removed member or a closed share link must stop working on every node, not only on the node that made the change.
- Workers that run jobs as users must see access changes made by the web nodes.

## What you need

- Packages: `@spinajs/authz-queue`, `@spinajs/authz`, `@spinajs/queue` and a transport that every node connects to.
- `import '@spinajs/authz-queue'` in the entry of every node, before the authz domains boot.
- A topic (fan-out) channel on the broker: every node must get every change, not one node per message ([Connections and routing](../../queue/02-connections-and-routing.md)).

## Steps

1. Import the package on every node. The import registers `QueueChangeBus` as a `ChangeBus`.
2. Name the bus in the root config, so a node that misses the import fails boot instead of falling back to the in-process bus.
3. Route the change events to a topic with `authz.bus.topic`, or route `AuthzChangeEvent` yourself in `queue.routing`; the explicit route wins.
4. Keep the decision TTL short enough to bound staleness while the broker is down.

```ts
// config/authz.ts, the same on every node
export default {
  authz: {
    bus: { service: 'QueueChangeBus', topic: '/topic/authz-changes' },
    cache: { ttlSeconds: 60 },
  },
};
```

5. Change access through `AuthzAdmin` as usual ([Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md)). Nothing else changes in your code: the next check on any node is evaluated again.

```ts sample
import '@spinajs/authz-queue';
import '@spinajs/authz-rbac';
import { authz } from '@spinajs/authz';

// Node A: an admin removes a member's role on a project.
export async function removeFromProject(assignmentId: string) {
  await authz().admin().revoke(authz().current(), assignmentId, { reason: 'member left the project' });
}

// Node B, a moment later: the cached allow is gone, so this check asks the models again.
export async function canEditProject(projectId: string) {
  return authz().can(authz().current(), 'project:edit', { type: 'project', id: projectId });
}
```

## How it works

```mermaid
sequenceDiagram
  participant Admin as AuthzAdmin (node A)
  participant BusA as QueueChangeBus (node A)
  participant Broker
  participant BusB as QueueChangeBus (node B)
  participant SvcB as AuthzService (node B)
  Admin->>BusA: publish(change) after commit
  Note over BusA: node A subscribers hear it at once
  BusA->>Broker: AuthzChangeEvent with Node and Change
  Broker->>BusA: own copy, skipped
  Broker->>BusB: AuthzChangeEvent
  Note over BusB: reviveChange(), drop if malformed
  BusB->>SvcB: change
  Note over SvcB: invalidate cached decisions by tag
```

- After a committed batch, `AuthzAdmin` publishes one `AuthzChange` with the tags of what changed (subjects, scopes, models).
- `QueueChangeBus.publish()` hands it to local subscribers, then emits an `AuthzChangeEvent` stamped with a random node id. Each node skips the event that carries its own id.
- On the other nodes, `reviveChange()` rebuilds the change from JSON and every domain invalidates the decisions those tags name.
- `AuthzBusRouteSource`, a configuration source, turns `authz.bus.topic` into `queue.routing.AuthzChangeEvent` when the `Configuration` loads, unless that route is already set.
- A node that cannot listen yet logs an error and retries every 5 seconds. Once it listens, it drops all its cached decisions, since it may have missed changes.

Details: [Queue change bus](../04-queue-change-bus.md) and [Caching and change propagation](../../authz/06-caching-and-change-propagation.md).

## Variations

- **Push changes to browsers.** With `@spinajs/http-socket`, connected clients get an `authz.changed` event for every change the bus delivers on their node ([Access change push](../../http-socket/11-access-change-push.md)).
- **Retry faster.** Subclass `QueueChangeBus`, override the protected `retryMs`, register it with `DI.register(MyBus).as(ChangeBus)` and name it in `authz.bus.service` ([Change bus: custom implementation](../04-queue-change-bus.md#change-bus-custom-implementation)).
- **No broker.** `@spinajs/authz-cache` ships `MessageBusChangeBus`, which carries the same changes on the message bus, through the database or Redis ([authz-cache](../../authz-cache/README.md)).
- **One process.** Leave the package out, or set `authz.bus.service: 'InProcessChangeBus'`: changes then reach only the node that made them.

## Pitfalls

- **A work queue loses changes.** Routed to a channel where one consumer takes each message, a change reaches one node only. Use a topic every node subscribes to.
- **Every node needs the import and the same route.** A node on another channel never hears the changes and serves stale decisions until they expire.
- **A topic set at runtime does nothing.** `authz.bus.topic` becomes a route only when the `Configuration` loads.
- **`authz.bus.service` is read from the root config only**; a domain cannot pick its own bus.
- **A lost broker connection loses changes.** After a reconnect the node listens again but keeps its cached decisions, so a change published in between applies only when they expire ([Important behaviour](../04-queue-change-bus.md#important-behaviour)).
- **A refused publish rejects after the local subscribers heard the change.** The other nodes then keep their cached decisions until the TTL ends.

## See also

- [Queue change bus](../04-queue-change-bus.md)
- [Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md)
- [Notify several services with one event](../../queue/recipes/02-broadcast-an-event.md)
- [Send each message to the right broker and channel](../../queue/recipes/04-route-messages.md)
