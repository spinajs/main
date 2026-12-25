---
"@spinajs/validation": patch
---

`validate(SomeDto)`, `tryValidate(SomeDto)` and `validateAsync(SomeDto)` with a class and no data now always fail with `invalid_argument` (`InvalidArgument` when thrown): a schema without `type` used to accept the class itself as the data, and one with `type: 'object'` threw `ValidationFailed`.
