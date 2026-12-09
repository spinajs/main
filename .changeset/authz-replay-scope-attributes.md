---
"@spinajs/authz-replay": minor
"@spinajs/authz-ir": minor
---

Captured scope attributes replay from the `authz-state` history trail. Importing `@spinajs/authz-replay` tracks `authz_scope_attribute` on that trail in full mode and registers `ScopeAttributeRowContributor`, whose key for a leaf is the row's `id` (`scopeAttributeId`), the subject id of its events. `AttributeHistoryContributor` of `@spinajs/authz-ir` gains the optional `project(change)`, which turns the changes a history logs into the leaves the captured-state check compares; a contributor without it is read as before.
