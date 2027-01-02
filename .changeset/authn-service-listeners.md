---
"@spinajs/authn-testing": major
---

`FakeAuthnService` takes its event listeners as `listeners` (was `sinks`): `FakeAuthnServiceDeps.listeners`. The harness port of `@spinajs/authn-testing` is `listeners` as well.

`FakeAuthnService` delivers as `AuthnAudit` does (`AuthnAudit.over`): a listener listed twice gets each event once, a failing listener no longer fails the operation, and a failing blocking listener stops it with `AuthnListenerFailed`, revokes the session it had just issued and re-publishes the told events as failures with reason `listener_failed`.
