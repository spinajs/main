---
"@spinajs/log": patch
---

The `logger` schema now validates and defaults `logger.file`, `logger.perf` (with `sqlMaxLength` and `logUnderThreshold`), `exitOnUncaught`, `targets`, `rules` and `filters`; a negative `perf.thresholds` entry or a bad `logger.file` value fails the boot with `InvalidConfiguration`.
