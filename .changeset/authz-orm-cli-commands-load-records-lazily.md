---
"@spinajs/authz-orm": patch
---

`spinajs migrate-up` no longer fails its table check on `authz_resource_ancestor`, `authz_scope_attribute`, `authz_scope_attribute_version` and the other authz-orm tables in an app that does not use them. The bin imports every file of `system.dirs.cli` to list the commands, and the authz-orm command files imported the record modules, so every `spinajs` run registered eight authz-orm models without their migrations. The commands now import what they run on when they run, before they boot the ORM: `authz:ancestors-rebuild` and `authz:ancestors-verify` the ancestor records, `authz:replay` the decision log, changelog and scope attribute records, `authz:compile --record` the policy version record.
