---
"@spinajs/authn-session": major
---

`SessionProvider.renewalMoves(session, thresholdMs)` says whether renewing a session would move its expiry. `DefaultSessionIssuer` asks its store this question before it writes a renewal, so a store that brings its own expiration strategy decides with that one. Before, the issuer asked the strategy of the configuration, and such a store was written on every request or too late.

Breaking for a subclass of `DefaultSessionIssuer`: the protected member `Expiration` is gone. The strategy belongs to the store; call `this.Store.renewalMoves()`. A store of your own inherits the method.
