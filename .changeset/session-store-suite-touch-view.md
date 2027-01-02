---
"@spinajs/authn-session": minor
---

`runSessionProviderConformance` has more cases about `SessionProvider.touch`. A session passed with an earlier, an unreadable or no expiration does not move the end of the stored one, pending or active. One passed with another owner, impersonator, creation time, external key or tenant changes none of them, and its `Data` is still written. A store of your own fails these cases when its `touch` takes more than `Data` from the session it is given, or matches it on more than the key and `State`.
