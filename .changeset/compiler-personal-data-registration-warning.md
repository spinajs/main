---
"@spinajs/compiler": minor
---

`spinajs build` warns with PRV001 at a `registerDataSubject()` or `registerPersonalData()` call whose first argument names no class, such as a loop over model classes: the manifest's `personalData` section cannot list that declaration, so the data map leaves it out. Call each once per class. A class written with a cast, parentheses, `satisfies` or `!` around it is now read as the class.
