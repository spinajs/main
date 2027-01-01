---
'@spinajs/authn': major
'@spinajs/authn-http': patch
'@spinajs/authn-testing': patch
---

`IdentityStatusCheck` is the one place that decides whether the status of an identity lets it act. Inject it and call `refusal(identity)` for the audit reason or `null`.

`SessionIssuer.restore` must answer `null`, not reject, for an id that is not a non-empty string. An own session issuer that throws there has to be changed. A missing session handle, which the types already forbid, is now an error instead of a silent refusal.
