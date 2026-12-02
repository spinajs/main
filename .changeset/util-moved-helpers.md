---
'@spinajs/util': minor
---

Adds helpers that tenancy-orm, tenancy and configuration kept as local copies: `jsonValue` returns a value as a JSON round trip gives it back and throws a `TypeError` naming the path of a non-finite number, a bigint or a cycle; `withOwnPath` and `withoutOwnPath` write or remove a value at a path into a copy, copying only the objects on the way and refusing unsafe segments; `unsafeKeyIn` finds an own `__proto__`, `prototype` or `constructor` key at any depth; `isPathPrefix` compares segment lists; `BoundedMap.setNewest` sets a key as the newest entry, moving a key already held to the end.
