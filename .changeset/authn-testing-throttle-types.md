---
"@spinajs/authn-testing": major
---

The types `ThrottleParams`, `FlowParams` and `BackoffParams` and the value `DEFAULT_THROTTLE` are removed: the kit uses those of `@spinajs/authn/contracts`. Import `ThrottleParams`, `ThrottleFlowParams` and `BackoffParams` from there, and write `throttleParams()` for the default parameters. New exported type `StatusFlags`, the status a seeded identity takes.
