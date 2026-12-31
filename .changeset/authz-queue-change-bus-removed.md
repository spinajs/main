---
"@spinajs/authz-queue": major
---

`QueueChangeBus` is removed: importing `@spinajs/authz-queue` no longer sends authorization changes to the other processes. `MessageBusChangeBus` of `@spinajs/authz-cache` replaces it.

**Check this when your application runs as several processes, also if you never named the bus.** The import, direct or through `@spinajs/users/queue`, used to make `QueueChangeBus` the bus of every application without `authz.bus.service`. Such an application now uses `InProcessChangeBus`: it starts without an error or a warning, and a role revoked in one process stays in force in the others until their cached decisions expire (`authz.cache.ttlSeconds`). An application with one process needs nothing.

In every process that reads or changes authorization data, the CLI (`system.cli.imports`) included:

```ts
import '@spinajs/authz-cache';
import '@spinajs/cache-redis'; // or '@spinajs/cache-orm', with its migration

export default { authz: { bus: { service: 'MessageBusChangeBus' } } };
```

- With both cache packages, also set `messageBus.transport`. With neither, a change stays in its process. An application that has only a message broker writes a `MessageTransport` (docs/message-bus/02-transports.md).
- `authz.bus.service: 'QueueChangeBus'` now stops the boot of the authz domains with an `AuthzConfigError`.
- Delete `authz.bus.topic` and `queue.routing.AuthzChangeEvent`. Nothing reads them and they are not reported.
- Deploy all processes together: the old bus and the new one do not hear each other. A change that arrives from another process carries no `actor`.

Removed with it: `AuthzChangeEvent`, `reviveChange`, `AuthzBusRouteSource` and `AUTHZ_BUS_TOPIC_CONFIGURATION_SCHEMA`.
