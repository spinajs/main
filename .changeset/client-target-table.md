---
"@spinajs/client": patch
"@spinajs/cli": patch
---

`GENERATOR_TARGETS` of `@spinajs/client` is removed before its first release: it said `available: true` for every target. `requestedTargets(options)` names the targets that a set of options asks for. `generate:client` no longer checks its flags against that table.
