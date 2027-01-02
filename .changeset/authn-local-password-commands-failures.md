---
"@spinajs/authn-local": minor
---

`spinajs authn:password` fails and names the code when an action hook refused the password; it no longer logs a success or prints the generated password. `spinajs authn:password-expire` exits with code 1 when at least one password could not be expired, so cron and a job scheduler see it.
