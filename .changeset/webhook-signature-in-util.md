---
"@spinajs/util": minor
"@spinajs/authn-http": patch
"@spinajs/authz-http": patch
---

`signWebhook()` and `WEBHOOK_SIGNATURE_HEADER` now live in `@spinajs/util/crypto`, so a receiver verifies both packages' webhooks with one implementation.
