---
"@spinajs/log": patch
"@spinajs/log-common": patch
---

The protected flag `MatchFilter.warned`, which nothing read, is gone, and so is a second check for a missing log target: `buildTargetDesc()` already refuses an unregistered type. Only a subclass of `FrameworkLogger` whose own `buildTargetDesc()` or `resolveLogTargets()` returns a target without an instance notices: its log call now throws a `TypeError` instead of `InvalidOperation`.
