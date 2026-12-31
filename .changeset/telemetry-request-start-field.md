---
"@spinajs/telemetry": patch
---

Log lines written during a request no longer carry the field `__telemetryStart`. The start time of the request is now the typed `req.storage.telemetry.startedAt`. A `TelemetryMiddleware` subclass that read `req.storage.__telemetryStart` reads that instead.
