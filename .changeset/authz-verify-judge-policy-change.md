---
"@spinajs/authz-verify": minor
---

`judgePolicyChange(before, after, assertions, options?)` gives the admin-write guard's verdict on a policy change. It refuses:

- with `AZV001` and the counterexample, a change that breaks an assertion;
- with `AZV090` or `AZV003`, a change after which an assertion that was decided is not;
- with `AZV005`, every change while an assertion names a holder the policy does not have, since such a typo would otherwise switch its assertion off.

Assertions already violated before the change are listed and never block. A listed assertion carries `code: 'AZV006'` when it names a permission or type the policy does not have (a typo, or a permission no policy permits yet) and `code: 'AZV090'` when no solver is installed, so a caller can tell those from an opaque term. So are assertions that were not decided before it either, including one on a permission the policy binds to nothing (`AZV006`: an ABAC permission that no policy permits yet).

`onUndecided: 'allow'` only lists what is not decided. `timeoutMs` bounds each verdict, and the solver is released when one runs out of time. A verdict that ran out of time, after the write or before it, refuses the write instead of counting as "not decided". A verdict is one per assertion: an assertion that was already violated does not catch a later, different violation of itself.
