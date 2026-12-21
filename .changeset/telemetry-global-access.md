---
"@spinajs/authz-http": patch
"@spinajs/telemetry": patch
---

The `'AccessPolicy'` slots of `SlotAccessPolicy` check at `$global`. Before, a type-level check let a role held in one organisation, or a token limited to one, read `/metrics` and the telemetry endpoints. Such callers now get 403 and no probe detail. Breaking: a role that grants `telemetry:read` (or the permission of any other `'AccessPolicy'` slot) must be held at the global scope; assign it without a scope. The scrape token is unchanged.
