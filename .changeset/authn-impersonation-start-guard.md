---
'@spinajs/authn': major
'@spinajs/authn-testing': major
'@spinajs/users': major
---

`AuthnImpersonationService.start` asks the registered `ImpersonationGuard` itself, after every other check and before the hooks on `authn.impersonation.start`. A hook on that action can only refuse a start.

- Removed: `ImpersonationGuardStartHook` of `@spinajs/users` and `FakeImpersonationStartHook` of `@spinajs/authn-testing`. An own hook that only asks the guard goes too. An app that decides in a hook alone registers an `ImpersonationGuard`; without one every start is refused, as before.
- A guard is enough now: an app with an own `ImpersonationGuard` and no hook on the action could start no impersonation, and can now start those its guard allows.
- The `impersonation.start` failure event carries the code of the guard (`forbidden`, `protected_role`, `escalation`, was `hook:<code>`), or `guard_error` when the guard throws (was `hook_error`).
