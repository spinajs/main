---
"@spinajs/orm": major
---

A recursive query (`withRecursive()`) with a belongs-to populate or a join callback was compiled as a plain select and returned only its anchor rows; the recursive CTE is now kept. `withRecursive()` inside a belongs-to populate callback or a join's query callback throws `NotSupported`.

Major, because calls that resolved now reject: a belongs-to populate or a join callback on a recursive query resolved with the anchor rows and now rejects (at the server for now, with a `NotSupported` once joins on a recursive query are refused), and `withRecursive()` inside a belongs-to populate or a join's query callback resolved with rows of the wrong builder and is now refused.
