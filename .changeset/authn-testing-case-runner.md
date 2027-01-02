---
"@spinajs/authn-testing": major
---

The behaviour rules and the conformance suites run their cases through one function. A pending case whose `dispose` fails is now failed, as the docs say; mocha reported it as pending before. A failed case whose `dispose` fails as well carries the second error as `cleanupError`, not as the list `cleanupErrors`. `executeCase` resolves to nothing: use `settleCase` for the status of a case. Mocha's timeout is 7 seconds longer than the timeout of the case, not 12.
