---
"@spinajs/authn-testing": major
---

The behaviour rule A24 (secrets and the session store at boot) and the facet kind `boot` are removed: the checks are those of `@spinajs/authn` and `@spinajs/authn-session`, which test them. The port `boot` has `start({ strategies })` alone; `checkConfig`, the type `CheckFinding` and the other members of `BootSpec` are gone, and with them the overrides `http`, `authn.strategies` and `authn.session.allowMemoryStore` of `ConfigOverrides`.
