---
"@spinajs/authn": patch
"@spinajs/authn-local": minor
---

A request for a mailed second-factor code counts in the `mfa` throttle flow, on the account with the codes the user enters, and a right code clears the count. A user who confirms every few minutes gets a mail each time. Three attempts are free, then the wait doubles from 1 second to 5 minutes (`authn.throttle.mfa`). `PasswordService.challengeCode` and the enrolment of `EmailCodeMfaStep` count there; login codes (`POST /auth/code/request`) stay in the `reset` flow.
