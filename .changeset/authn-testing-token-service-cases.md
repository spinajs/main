---
"@spinajs/authn-testing": minor
---

`runTokenServiceConformance` also checks `touch`, `revokeById`, `revokeTenant` and `deleteExpired`. A `TokenService` of your own that runs the suite is now held to the contract in these four methods.
