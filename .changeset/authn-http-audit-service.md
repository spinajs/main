---
"@spinajs/authn-http": patch
---

The routes of authn-http publish their audit events through `AuthnAudit.publishIn` with the context of the request. An event now carries the time the request was handled from, the same as the events of the other authn packages, instead of the moment of the publish.
