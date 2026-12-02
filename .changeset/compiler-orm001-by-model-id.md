---
"@spinajs/compiler": patch
---

Doctor `ORM001` finds the model of a `@FromModel` argument by its id (`<package>:<ClassName>`), from the package the argument's type lives in. Two packages with a model class of one name no longer hide each other: the unguarded one is reported, the guarded one is not.
