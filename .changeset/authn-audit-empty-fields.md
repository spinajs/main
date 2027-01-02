---
'@spinajs/authn': minor
---

`AuthnAudit.publishIn`, `holdIn` and `publishDetached` leave a field that is `undefined` out of the event, so a caller passes an optional session, reason or data as it has it. An event of a login or an MFA challenge without a session handle no longer has a `session` key that holds `undefined`.
