---
"@spinajs/authz-verify": patch
---

The exact engine no longer proves `separated(a, b)` when the two permissions admit a common principal type on a path it did not keep: it kept one path per holder, so a relation that allows both `user` and `service` counted as `user` only, and `separated` held although a service holding both is allowed both. It now compares the principal types every accepting edge admits, and leaves an overlap without a counterexample to the bounded engine (`AZV090` without `z3-solver`).
