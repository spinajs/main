---
"@spinajs/log": major
"@spinajs/fs": major
---

A misspelled strategy name in `cleanupStrategy` of `fsTemp`, or in `archiveStrategy` and `retentionStrategies` of a file log target, gives `ServiceNotFound`, not `ResolveException`. The protected method `resolveStrategy()` of `LogArchiveService` is removed. Migration: catch `ServiceNotFound` of `@spinajs/di`; instead of an override of `resolveStrategy()`, register your class under the strategy, `DI.register(MyStrategy).as(SizeLogArchiveStrategy)`, or name it in the configuration.
