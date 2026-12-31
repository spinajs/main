---
"@spinajs/authz": major
"@spinajs/authz-queue": major
---

`QueueChangeBus` is removed: importing `@spinajs/authz-queue` no longer sends authorization changes to the other processes. `MessageBusChangeBus` of `@spinajs/authz-cache` replaces it.

**Check this when your application runs as several processes, also if you never named the bus.** The import, direct or through `@spinajs/users/queue`, used to make `QueueChangeBus` the bus of every application without `authz.bus.service`. Such an application now uses `InProcessChangeBus`: it starts without an error or a warning, and a role revoked in one process stays in force in the others until their caches expire: by default up to two minutes for a role assignment (`authz.rbac.cache.assignmentsTtlSeconds`, then `authz.cache.ttlSeconds`; docs/authz-cache/README.md, "What a missed change costs"). An application with one process needs nothing.

In every process that reads or changes authorization data, the CLI (`system.cli.imports`) included:

```ts
import '@spinajs/authz-cache';
import '@spinajs/cache-redis'; // or '@spinajs/cache-orm', with its migration

export default {
  authz: { bus: { service: 'MessageBusChangeBus' } },
  cache: { redis: { url: 'redis://redis:6379/0' } }, // only for cache-redis: without it the client connects to 127.0.0.1
};
```

- With both cache packages, also set `messageBus.transport`. With neither, a change stays in its process. An application that has only a message broker writes a `MessageTransport` (docs/message-bus/02-transports.md).
- `authz.bus.service: 'QueueChangeBus'` now stops the boot of the authz domains with an `AuthzConfigError`.
- Delete `authz.bus.topic` and `queue.routing.AuthzChangeEvent`. A left-over key stops the start, for example with `authz.bus.topic must NOT be valid`.
- `MessageBusChangeBus.publish()` logs a publish the transport refuses and resolves; `QueueChangeBus.publish()` rejected.
- Deploy all processes together: the old bus and the new one do not hear each other. A change that arrives from another process carries no `actor`.

Removed with it: `AuthzChangeEvent`, `reviveChange`, `AuthzBusRouteSource` and `AUTHZ_BUS_TOPIC_CONFIGURATION_SCHEMA`.
