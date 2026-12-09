---
"@spinajs/authz-ir": minor
"@spinajs/authz-verify": patch
---

A permission binding covers several resource types: `PermissionBinding.also` (`boundTypes`, `relationOn`) and `FragmentBinding.also`. The merge binds each type through its own combine route and no longer drops a second type with a conflict; `IREvaluator` checks and lists every bound type, `validateIR` reports `IR005` per type, decision replay splices from the binding of the record's type, and `irToRebacConfig` reports a multi-type permission in `problems`. `authz:verify` analyses every type a permission is bound to (`bindingViews`): an assertion over such a permission can now be violated on a type other than the first. No policy hash moves: no compiler emits `also` yet.
