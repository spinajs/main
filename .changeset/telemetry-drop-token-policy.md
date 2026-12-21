---
'@spinajs/telemetry': major
---

Breaking: the deprecated `TelemetryTokenPolicy` is removed, and a slot naming `'TelemetryTokenPolicy'` now fails the controller's registration. Use the `'AccessPolicy'` slot (the default) with `telemetry.auth.token`, which becomes the `service:telemetry` principal in `authz.http.services`.
