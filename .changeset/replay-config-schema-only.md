---
"@spinajs/replay": patch
---

The `replay` section is checked and defaulted by its schema only, also in a process whose configuration resolved before the package was imported: `replayLimits()` no longer re-checks the values and throws `InvalidConfiguration` for a refused section instead of `InvalidOperation`. The package config now ships the defaults, and `ReplayConfigBootstrapper` registers the schema again after `DI.clearCache()`.
