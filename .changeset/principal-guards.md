---
"@spinajs/principal": minor
---

`@spinajs/principal` exports the guards `isPrincipal`, `isPrincipalRef`, `isResourceRef`, `isCeiling` and `isAuthnFacts` for a value read from an untyped place, such as the store of a request. `isPrincipal` checks the fields that say who acts and under which restriction (`type`, `id`, `authenticated`, `onBehalfOf` without a cycle, `delegation`, `ceiling`, `authn`, `companions`), not `source`, `attributes` or `identity`; null counts as absent.
