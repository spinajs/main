---
"@spinajs/log": patch
---

A first message argument of `0`, `false`, `''` or `null` is no longer lost: `log.info('count %d', 0)` writes `count 0`, and `log.info('flag', false)` writes `flag false`.
