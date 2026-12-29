---
"@spinajs/di": patch
---

A factory injected with `@Inject` or `@Autoinject` gets the container that builds the consumer, as `resolve()` already did, and two injected factories no longer mix in an isolating child container such as the one of `createTestApp({ scope: 'child' })`. A string key registered in a parent container is injected instead of `null`. The value an injected factory returns is no longer disposed with an isolating child, as for every factory.
