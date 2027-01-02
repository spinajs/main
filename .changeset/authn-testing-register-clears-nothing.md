---
"@spinajs/authn-testing": minor
---

The rule A06 checks that a success clears no backoff in the `register` flow, as it did for `reset`. `FakeBackoffThrottle` cleared the account key there; it does not any more. An own `AuthnThrottle` that clears keys for `register` now fails `A06/store`.
