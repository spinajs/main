---
"@spinajs/compiler": patch
---

Routes guarded by `@TelemetryAccess(endpoint)` are in the manifest with their policy, `TelemetryAccessPolicy`. `spinajs doctor` no longer reports HTTP002 for the seven endpoints of `@spinajs/telemetry`, nor for an application's own route with that decorator. Nothing changes at run time: the routes were guarded before.

`manifest:diff` against a manifest from an earlier build reports these routes once as breaking (`policy TelemetryAccessPolicy(stats) now required`), so a CI step with `--fail-on breaking` fails once. Accept that change and compare with the new manifest from then on.
