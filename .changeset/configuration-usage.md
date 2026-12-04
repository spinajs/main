---
"@spinajs/configuration": minor
---

`FrameworkConfiguration` starts the anonymous usage ping of `@spinajs/usage` once per process after a successful `resolve()`, from `process.cwd()`. New config key `system.usage.enabled` (boolean, default `true`) turns it off per app; `SPINAJS_USAGE_DISABLED=1` and `DO_NOT_TRACK=1` turn it off per process. Subclasses can override the protected `reportUsage()` and `usageOptions()`.
