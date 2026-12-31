---
"@spinajs/authn-session": patch
---

`DefaultSessionIssuer.revokeHandle` answers `true` only for the call that ended the session. Before, each of two parallel calls answered `true`, so a double click on "end this device" gave two successes and two `session.revoke` audit events. Now the second call answers `false`, and `DELETE /user/sessions/:handle` answers 404 to it.
