---
"@spinajs/authn-session": minor
---

The new entry point `@spinajs/authn-session/testing` exports `runSessionProviderConformance(makeProvider, options?)`, the mocha tests that every shipped session store passes. Run it against a `SessionProvider` of your own. The option `interleave` lets the suite write a session while `touch` renews it. It needs `mocha` and `chai`, which are optional peer dependencies.
