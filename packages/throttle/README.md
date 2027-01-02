# `@spinajs/throttle`

One place that counts attempts and requests, for logins, mailed codes and rate limits.

- `Throttle`: growing waits per account and address, by flow. It never locks a key.
- `ThrottleStore`: keeps the counts, also fixed windows (`increment`). `@spinajs/http` and `@spinajs/authn` use it.
- `MemoryThrottleStore`: the store of one process, used when no other one is registered.
- `DbThrottleStore` of `@spinajs/throttle/db`: the store of every process, in a table of your SQL database.
- `KeyedBackoff`: the table of one flow, for a single counter without flows.

Full documentation: [`docs/throttle`](../../docs/throttle/README.md).
