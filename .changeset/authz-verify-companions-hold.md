---
"@spinajs/authz-verify": minor
---

The bounded engine reads a relation marked `companionsHold` (every RBAC role, and the `owner`, `self` and `@Relation` columns of `@spinajs/authz-orm`) as the engines do: a stored subject that is one of the principal's companions holds it for the principal. Each universe places a companion of each type such a relation admits, and a counterexample lists the ones it uses under `principal.companions`. `separated` over such relations is no longer proved by the exact engine when the two permissions need different principal types, `never` and `isolated` count a companion's tuples among the principal's own, and an assertion that held only because companions were ignored is now `violated` (`AZV001`). A domain with `authz.principals.companions: 'refuse'` is unchanged.
