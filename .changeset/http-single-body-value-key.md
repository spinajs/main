---
'@spinajs/http': patch
'@spinajs/compiler': patch
---

The only `@Body()` argument typed `DateTime` reads the body field of its name, never the whole body: `{}` or `{"other": 1}` is an absent date (`undefined` for `at?: DateTime`) instead of 400. A custom hydrator opts in with `static ReadsValue = true` (`ArgHydrator.ReadsValue`, default `false`). The compiler records such an argument as a body field in the manifest's wire format, so a generated client sends `{"at": ...}`.
