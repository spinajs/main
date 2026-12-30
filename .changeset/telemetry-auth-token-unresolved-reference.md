---
"@spinajs/telemetry": patch
---

A `telemetry.auth.token` that cannot be loaded is refused. When the value is still a reference such as `aws-secrets://prod/metrics-token`, because no imported package registers its protocol, the boot stops with an `InvalidConfiguration` that names the key. A token that itself begins like `name://` is refused too: generate another one.
