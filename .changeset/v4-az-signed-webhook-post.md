---
"@spinajs/util": minor
"@spinajs/authn-http": patch
"@spinajs/authz-http": patch
---

New in `@spinajs/util/crypto`: `postSignedWebhook({ url, secret, timeoutMs }, body)` sends a signed webhook as SpinaJS does, without following a redirect, and `webhookOrigin(url)` gives the part of its URL that is safe to log. The webhooks of `authn-http` and `authz-http` use both; their requests and log lines stay the same.
