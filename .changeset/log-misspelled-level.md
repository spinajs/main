---
"@spinajs/log": major
---

`LevelFilter` and `AutoFlushTarget` throw `InvalidOption` for an unknown level name in `min`, `max` or `flushLevel`. Before, `min: 'wran'` kept every entry and `flushLevel: 'eror'` never flushed. The start fails when every logger uses the filter or target (rule `*`, `logger.filters`). One used only by some loggers fails at their first log line, and at each one after it. Migration: use trace, debug, info, success, warn, error, fatal or security, in lower case. `flushLevel: 'off'` is not a level: use the inner target without `AutoFlushTarget`.
