---
"@spinajs/authz-verify": minor
---

The bounded engine decides policies that read `actor.*` (ABAC `actorTypes`): it searches universes without an actor apart from the principal and with an actor of each type the policy names or of one it does not, and names the actor of a counterexample by the id a model gives `actor.id`. A conditional tuple's caveat reads the principal as the actor, as the engine does. A caveat's `principalTypes` (from `@spinajs/authz-ir`) are matched against the principal's type and a companion of each listed type, which a counterexample shows as `principal.companions`. `Scenario.actor`, `renderScenario`'s `actor:` and `companions:` lines, and the text of `describeCounterexample` and `describeWidening` (`acting through <actor>`, `(companions ...)`) carry them. A caveat that compares `actor.type` with a reference stays `unknown`.
