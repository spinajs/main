---
"@spinajs/authn-local": patch
---

An app started with `--env=prod`, and with no `APP_ENV` or `NODE_ENV`, now gets the breached-password check, as it already did with `--env prod`. New passwords there are checked against Have I Been Pwned; set `authn.local.policy.blocklist` to `null` to keep the check off.
