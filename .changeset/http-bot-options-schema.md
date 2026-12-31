---
"@spinajs/http-bot": minor
---

The reCAPTCHA verifiers check their `http.bot.verifiers` entry with an options schema: a missing `secret` or a bad `maxAgeSeconds`, `minScore`, `timeoutMs`, `endpoint` or `expectedHostnames` stops the start with `InvalidConfiguration` (it was `InvalidOption`, or a check that let stale tokens or low scores through), also in a subclass. The constructors take the options with the defaults filled in; code that creates a verifier itself passes them through `checkOptions()` first.
