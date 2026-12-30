---
"@spinajs/compiler": patch
"@spinajs/compiler-api": patch
---

A permission given as a constant is in the manifest with its value: `@Access(SCHEDULER_PERMISSIONS.read)` is recorded as `scheduler:read`, where it was the text `undefined`. A string in a constant object is read when its type is that one string (`as const`, `readonly`, a `declare const` of another package), in every decorator argument. A permission of `@Access` or `@SocketAccess` that the build cannot read, also one in a list, is recorded as `access: []`: a rule whose permissions are not known. Rebuild the manifest; OpenAPI and AsyncAPI documents of such routes then show the true permissions.

`manifest:diff` against a manifest from an earlier build reports each such route once as widening (`access (undefined) -> (scheduler:read)`), among them the 15 routes of `@spinajs/scheduler-http`. A CI step with `--fail-on widening` fails once; `--fail-on breaking` does not. Nothing changes at run time.
