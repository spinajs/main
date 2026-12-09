---
"@spinajs/manifest": minor
---

The manifest diff has an `authz` section. It covers:

- entry-point access of socket commands and events, queue handlers, schedules and CLI commands, and of routes where the `permissions` section has no row. The OR/AND structure is kept and the options object of an access policy is shown. `Public` and `AllowAnonymous` are open declarations, not guards;
- access resources;
- `spinajs-authz-ignore` comments;
- the policy hash.

A change is `widening` when entry access changed other than by a pure strengthening (a guard removed, a requirement dropped or swapped, an alternative added), when anonymous callers are let in, or when an access resource is dropped.

`diffManifest(base, head, { permissions })` also carries a holder x permission table computed by `@spinajs/authz-verify`. A narrowing row makes the diff breaking. Every widening row makes the diff `widening`, whatever its code (`AZV010`, `AZV002`, `AZV003`, `AZV007`, `AZV090`, or a row of holder `opaque`). `failsOn(diff, level)` implements the fail levels `breaking` and `widening`. `spinajs manifest:diff` shows the `authz` section for manifests that have one. An entry point that gains its first guard, or that anonymous callers stop reaching, is breaking, so `--fail-on breaking` can now fail where it passed before.
