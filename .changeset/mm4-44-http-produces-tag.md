---
"@spinajs/http": minor
---

From the 3.x merge-up (#966): Breaking: the controller cache reads the repeatable JSDoc tag `@produces <media-type>` into `IMethodDoc.produces`, so a `produces` extractor an application appended to `tagExtractors` no longer runs (put it first with `unshift`).
