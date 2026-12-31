---
"@spinajs/telemetry": patch
---

The API document of an application with a manifest lists every field of the reply of `GET /telemetry/health`; the process fields are optional. The reply type `IHealthReport` is exported. Without a manifest, the 503 of `GET /telemetry/ready` is described with its body.
