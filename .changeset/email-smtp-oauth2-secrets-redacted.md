---
"@spinajs/email-smtp-transport": patch
---

Security fix: with an `auth` of type `OAuth2`, a server whose refusal quotes the client's `AUTH XOAUTH2` line put the base64 of the access token into the verify or send error, and a token endpoint whose error description quotes the refresh token or client secret put them into the `EAUTH` error nodemailer reports. The package logged both at `error` and set them as the cause of `UnexpectedServerError`, or rethrew them from `send()`. Now the access token, refresh token and client secret (raw from 4 characters) and the `AUTH XOAUTH2` argument (base64, with or without padding) are redacted from those errors like the password forms. Patch: what an application sees changes only in the text of an error that held such a secret; an OAuth2 login that works is unchanged.
