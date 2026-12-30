---
"@spinajs/http": patch
"@spinajs/http-socket": patch
---

`@Idempotent`, `@RateLimit` and socket idempotency use the `IdempotencyScopePart` parts of the whole container lineage. A part registered in a child container that resolves its own middleware (`isolateSingletons: true`, or a controller registered there) now adds to the parts of its parents, such as the tenant of `@spinajs/tenancy-http`; before, it hid them. A plain `DI.child()` still uses the parts of the root. A part registered as a factory or with `@NewInstance()` is used too; it was left out before.

Register a part as a class or a factory: one bound only with `asValue('IdempotencyScopePart')` is no longer read.

Keys change in an application that has such a part, or that registers a replacement of a part both in its place and in the list: there a repeat of a request sent before the upgrade runs again, and rate-limit counters may start again. To replace a parent's part in a child container on purpose, register a class of the same name in the child; to leave the part out, let that class return `undefined`.
