---
"@spinajs/simulation": patch
---

A booted simulation sets `logger.exitOnUncaught: false`, so the log's process handlers no longer end the run when a crashed replica's park, which nobody awaits, rejects while the app is live. The harness trap decides about that rejection as it does without a booted app.
