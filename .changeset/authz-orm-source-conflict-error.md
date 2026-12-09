---
"@spinajs/authz-orm": patch
---

`authz:compile` fails, and writes nothing, when a model or another fragment defines a relation a registered `IRFragmentSource` declares otherwise, such as the `parent` of `file`, `dir` or `fs` that `@spinajs/authz-fs` declares. The compiled IR would then read another scope chain than the engine walks, and `authz:verify` could prove what the runtime breaks. At boot the conflict is still only logged.
