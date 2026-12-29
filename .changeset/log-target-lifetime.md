---
'@spinajs/log-common': major
'@spinajs/log': major
'@spinajs/log-otlp': major
---

Every log target has one instance per target `name`, set on `LogTarget` instead of on each class. Two `RetryingTarget`, `FallbackGroupTarget`, `SplitGroupTarget` or `AutoFlushTarget` definitions no longer share the inner targets of the first one. The console, JSON, memory and black hole targets stay one per type.

Migration: a target of your own without a lifetime decorator was one instance per type and is now one per target `name`; add `@Singleton()` to keep one. Two wrapper definitions with one `name` still share an instance, so give each its own `name`. Two `OtlpLogTarget` definitions with one `name` and different endpoints are now one instance: give each its own `name`. The same holds for `addTarget()`: use a new `name` to send to another endpoint.
