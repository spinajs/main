---
"@spinajs/log-source-graphana-loki": patch
---

`GraphanaLogTarget` ignores entries of its own logger `LogLokiTarget`, so a `*` rule at `trace` no longer pushes one more line to Loki after every push.
