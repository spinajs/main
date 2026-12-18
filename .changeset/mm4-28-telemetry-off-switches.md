---
"@spinajs/telemetry": minor
---

From the 3.x merge-up (#905): `telemetry.endpoints.<name>.enabled` and `telemetry.http.enabled`. `false` answers 404 on that endpoint to every caller, or stops the request middleware from recording any http metric or request statistic.
