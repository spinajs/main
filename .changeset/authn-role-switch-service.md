---
'@spinajs/authn': minor
'@spinajs/authn-http': major
---

`AuthnRoleSwitchService` is the role switch for code that is no HTTP route. `held(session)` lists the roles a session may switch to; `switchTo(session, role, password, ctx)` checks the role and the fresh authentication, runs the `authn.role.switch` hooks and answers the new session with the narrowed principal, or the code of the first failed check. It throws `SessionEnded` when the session ends meanwhile. An error of a `RoleSource` or a `PrincipalFactory` is thrown too.

- `RoleSwitchInput` and the types of the action `authn.role.switch` moved to `@spinajs/authn`: import `RoleSwitchInput` from `@spinajs/authn/hooks`, no longer from `@spinajs/authn-http`.
