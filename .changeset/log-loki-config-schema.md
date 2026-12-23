---
"@spinajs/log-source-graphana-loki": patch
---

`GraphanaLogTarget` definitions in `logger.targets` are checked by a schema at boot: a wrong type or an out-of-range `interval`, `bufferSize`, `maxBufferSize` or `timeout` fails the boot with `InvalidConfiguration`.
