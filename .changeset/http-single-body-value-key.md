---
'@spinajs/http': major
'@spinajs/compiler': patch
---

The only `@Body()` argument typed `DateTime` reads the body field of its name, never the whole body, whatever hydrator an app registers as `'DateTimeHydrator'`: `{}` or `{"other": 1}` is an absent date (`undefined` for `at?: DateTime`, `DateTime.invalid` for a required `at: DateTime`, 400 for `@Body({ required: true })`) instead of 400 "not a valid date". A `text/plain` body holding a bare date no longer reaches the argument: it reads as absent, without an error. A custom hydrator opts in with `static ReadsValue = true` (`ArgHydrator.ReadsValue`, default `false`). The compiler records such an argument as a body field in the manifest's wire format, so a generated client sends `{"at": ...}`.

Major, by the practice of #1417: a call that ran now does something else (`{}` to a required date answers 200 with an invalid `DateTime`, a `text/plain` date is dropped). See `docs/upgrading/4.0.md`, "The only `@Body()` date reads its field".
