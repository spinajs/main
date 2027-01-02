---
"@spinajs/authn-oidc": minor
"@spinajs/authn-http": minor
---

`GET /user/sessions` shows the address and the browser of a session that began with an OpenID Connect or GitHub login. `OidcLogin` stores the client ip and user agent in the new session, as the password and key logins do; a store that cannot keep them logs a warning and the login goes on.

`@spinajs/authn-http` exports `stampClient(sessions, handle, client)`, the function its own login routes use, for login routes outside the package.
