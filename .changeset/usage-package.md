---
"@spinajs/usage": minor
---

New package `@spinajs/usage`: an anonymous usage ping. Once a day per project and machine it sends a hashed project id (from the git remote), a random machine id, the versions of the installed `@spinajs/*` packages, the Node major version, platform and environment class to PostHog EU. No paths, host names or IPs. Off with `SPINAJS_USAGE_DISABLED=1`, `DO_NOT_TRACK=1`, in CI, in tests and test runners; `SPINAJS_USAGE_DEBUG=1` prints the event instead. Nothing calls it yet, and it sends nothing while the PostHog key is empty.
