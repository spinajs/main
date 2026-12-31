---
"@spinajs/authz-cache": minor
"@spinajs/authz": minor
---

New package `@spinajs/authz-cache`: `MessageBusChangeBus`, an authz `ChangeBus` on `@spinajs/message-bus`. A role, grant or policy change published on one process drops the cached decisions of every process the message bus reaches. Select it with `authz.bus.service: 'MessageBusChangeBus'`.

- **Transport:** the changes go through the application's database with `@spinajs/cache-orm`, or over Redis with `@spinajs/cache-redis`. With both packages, set `messageBus.transport` to `DbMessageTransport` or `RedisMessageTransport`: the application does not start without the setting, or with a name that is not registered. With neither package it starts, and the changes stay in the process.
- **Cached values:** a change also drops the values cached with `@spinajs/cache` under its decision tags, `authz:<domain>:<tag>`. An application in a child container passes that container to `cache(name, container)` for such values: `cache()` alone uses the root container, which these changes do not reach.
- **Missed changes:** a process that starts to listen, or whose connection had a gap, drops its cached decisions and reloads its models once. This is a `local` change: it is not sent to other processes.
- **Failures:** a change the transport refuses is not sent again. It is logged and counted as `messageBus.publishFailed`.

`@spinajs/authz` exports `invalidationTags`, the mapping from change tags to decision-cache tags it already used.
