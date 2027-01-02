---
"@spinajs/authz-ir": patch
---

`authz:replay` answers `unreplayable` and names the model, instead of `divergent`, when the replayed answer differs and a model of the domain has no `toIR`. An equal answer stays `faithful`. With `--fail-on unreplayable` the command now also fails for these decisions, where it passed before.
