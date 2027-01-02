---
'@spinajs/authn': major
---

`DefaultAuthnService` hands `completeMfa` and `stepUp` to an injected service of their own. A subclass that injects its own `Policy`, `Throttle`, `Sessions`, `Status`, `Auditor` or `Hooks` no longer changes the second factor that way, nor, for `Sessions`, `Auditor` and `Hooks`, the start of a session: register the service instead. Answers and audit events stay the same.
