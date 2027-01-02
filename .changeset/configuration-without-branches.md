---
"@spinajs/configuration-common": minor
"@spinajs/configuration": minor
---

`Configuration.withoutBranches(fn)` runs `fn` as if no configuration branch were active: `get` and `@Config` answer the shared values inside it, also after an `await`. Use it for a value that serves every unit of work, such as one a service keeps. `@Config(path, { branches: false })` does the same for one property.
