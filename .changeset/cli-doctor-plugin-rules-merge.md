---
"@spinajs/cli": patch
---

`spinajs doctor` runs the doctor rules of the app's compiler plugins again and reports a plugin it could not load (PLG002) or a plugin list it could not read (PLG006). The merge of #2118 dropped the `doctorRulesFor()` call #2187 added.
