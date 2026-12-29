---
"@spinajs/compiler": patch
---

`spinajs build` no longer follows a configuration schema through functions that call each other in a circle. The call that closes the circle gets the note `CMP001`, and a schema that is only registered that way is missing from `configModules`. Register it through a function outside the circle. The check at run time does not change.
