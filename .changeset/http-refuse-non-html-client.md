---
"@spinajs/http": patch
---

A `TemplateResponse` answers a client that does not accept HTML with 400 and a JSON error also when `serverError.pug` is missing from the build; it answered 500 before.
