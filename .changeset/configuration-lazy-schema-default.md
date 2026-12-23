---
"@spinajs/configuration": minor
---

A lazy value (`ConfigVar`, a protocol value) that reads `null` or `undefined` now reads as the schema default of its key until it has a value. Before, it read `null`, so a switch with `default: true` was off, and a rule such as `minimum: 1` refused the boot because of the coerced `null`. As for an absent key, the schema default goes before a default given at the read.
