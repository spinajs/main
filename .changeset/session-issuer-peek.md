---
"@spinajs/authn": major
"@spinajs/authn-session": major
"@spinajs/http-socket": minor
"@spinajs/authn-http": patch
"@spinajs/authn-testing": minor
---

`SessionIssuer` has a new member `peek(rawId)`: `restore` for a check that is no user activity. It neither extends the session nor records that it was seen.

**Breaking:**

- A `SessionIssuer` of your own must implement `peek`. An idle socket now times out with such an issuer too; before, each re-check restored the session.
- `peekingSessions(fn)` of `@spinajs/authn-session` is gone: call `sessions.peek(rawId)`.
- A subclass of `DefaultSessionIssuer` that overrides `restore` overrides `peek` as well, because `peek` no longer calls `restore`.

`SocketPrincipalSource.authenticate(handshake, check?)` of `@spinajs/http-socket` gets a second argument, set only when the default `revalidate` asks again for a live connection. A source of your own that takes one parameter compiles and works as before. A subclass of `SessionSocketPrincipalSource` that overrides `authenticate` must pass `check` on to `super.authenticate(handshake, check)`, or each sweep extends the session and an idle socket never times out.
