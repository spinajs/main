---
"@spinajs/authn-local": major
---

**Breaking:** `LocalPasswordPolicy` gets the blocklist of `authn.local.policy.blocklist` by injection. When it runs does not change.

- `LocalPasswordPolicy` resolves to a promise. Write `await DI.resolve(LocalPasswordPolicy)`.
- The blocklist is resolved at boot with the policy. One whose `resolve()` fails now fails the boot; before, each password change failed until it worked.
- A subclass reads the property `Blocklist` instead of `blocklist()`, `createBlocklist()`, `blocklistType` and `BlocklistName`, which are gone.
- Import `PASSWORD_HARD_CAP` from `@spinajs/authn/contracts`; `@spinajs/authn-local` no longer exports it.
- A blocklist registered in a child container is found by a policy that is resolved there.
