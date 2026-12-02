---
"@spinajs/queue-amqp-transport": major
---

A `host` without `://` must be a host name or an IP address: one with a `:`, `/`, `\`, `?`, `#` or whitespace is now refused by `resolve()` with `InvalidArgument('Queue connection <name> has a host that is not a host name: ...')`, before any lookup, as one with an `@` already was. Write `broker:5672` as `host: 'broker', port: 5672`, `[::1]` as `::1`, and `broker/prod` as `host: 'broker', options: { vhost: 'prod' }`, or use an `amqp://` URL. Such a host never connected: the whole value went to the resolver as one name.
