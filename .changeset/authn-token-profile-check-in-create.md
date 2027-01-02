---
"@spinajs/authn-token": major
---

`DbTokenService.create` asks the `TokenProfilePolicy` itself whether the owner may pin the token to the requested profile, before any action hook runs. A profile the policy does not list still answers `{ ok: false, reason: 'invalid_scope' }` and audits nothing.

Removed: `TokenProfileHook`, `TOKEN_PROFILE_HOOK_ORDER` and `PROFILE_REFUSED`. To change which profiles are allowed, register your own `TokenProfilePolicy`; to refuse a create for another reason, add a before hook on `authn.token.create`.

A policy that throws still fails the create and stores nothing. `create` now rejects with the error of the policy, as `validate` does, not with `ActionHookFailed`, and no `token.create` failure is audited for it. `POST /user/tokens` then answers as for any other internal error instead of 403 `hook_error`.
