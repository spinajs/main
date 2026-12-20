---
"@spinajs/telemetry": patch
---

From the 3.x merge-up (#900): Breaking: /telemetry/health answers `{ status: 'up', manifest }` only, unless the caller passes `telemetry.auth.policies.probeDetail` (default: `telemetry:read`).
