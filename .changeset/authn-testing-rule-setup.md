---
"@spinajs/authn-testing": patch
---

The behaviour rules share one copy of their set-up steps. A case that logs in over HTTP now says at once when the login answers something other than 200 or sets no session cookie; `A07`, `A08`, `A10` and `A13` went on before.
