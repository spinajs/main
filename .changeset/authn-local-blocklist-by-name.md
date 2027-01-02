---
"@spinajs/authn-local": major
---

**Breaking:** `LocalPasswordPolicy` gets the blocklist of `authn.local.policy.blocklist` by injection. When it runs does not change.

- `LocalPasswordPolicy` resolves to a promise. Write `await DI.resolve(LocalPasswordPolicy)`.
- The blocklist is resolved at boot with the policy. One whose `resolve()` fails now fails the boot; before, each password change failed until it worked.
- An override of `blocklist()` or `createBlocklist()` is not called any more, so its list does not run. Register the list as a `PasswordBlocklist` and name it in `authn.local.policy.blocklist`.
- A subclass reads the property `Blocklist` instead of `blocklist()`, `createBlocklist()` and `blocklistType`, which are gone.
- Register the class of your policy, not a factory that calls `new`: only a policy that the container builds gets its blocklist. Without it `check()` throws `InvalidOperation` while `authn.local.policy.blocklist` names one.
- Import `PASSWORD_HARD_CAP` from `@spinajs/authn/contracts`; `@spinajs/authn-local` no longer exports it.
- A blocklist registered in a child container is found by a policy that is resolved there.
