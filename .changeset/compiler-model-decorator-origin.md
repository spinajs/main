---
"@spinajs/compiler": patch
---

A `Model` decorator that resolves to another package than `@spinajs/orm` (such as `@PersonalData.Model` of `@spinajs/privacy`) no longer makes a class a model; before, any class decorator named `Model` did, with the first one's argument as the table name. A `Model` whose origin the build cannot resolve still makes a model.
