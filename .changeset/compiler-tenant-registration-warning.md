---
"@spinajs/compiler": minor
---

`spinajs build` warns with TEN016 at a `registerTenantModel()` call whose first argument names no class, such as a loop over model classes: the manifest cannot list that tenant model, so the tenancy rules of `spinajs doctor` do not check it. Call `registerTenantModel` once per class. A class written with a cast, parentheses, `satisfies` or `!` around it is read as the class.
