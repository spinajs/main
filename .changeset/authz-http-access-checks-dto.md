---
"@spinajs/authz-http": major
---

A generated client can call `POST /user/access/checks`: the route declares its body, so the manifest, the OpenAPI document and the client's `checks()` carry `{ checks }`. The request and the answer on the wire stay the same.

Breaking: `@AccessChecks()` and the type `AccessChecksBody` are replaced by the class `AccessChecksDto`. In your own route, `@AccessChecks() checks: AccessChecksBody` becomes `@Body({ required: true }) body: AccessChecksDto`, and `checks` becomes `body.checks`. `ACCESS_CHECKS_SCHEMA` describes the whole body now, not the list alone.
