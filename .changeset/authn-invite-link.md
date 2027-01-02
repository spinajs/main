---
"@spinajs/authn": minor
"@spinajs/authn-local": minor
"@spinajs/email": major
---

An administrator can hand out an invitation as a link, for an application without mail. `PasswordService` has a new optional method, `inviteLink(id, ctx, { actor?, mail? })`. It answers `{ url, expiresAt, mailed }` once, for an account that waits for its invitation; with `mail: true` the same link is also mailed. A new link voids the one before. It needs `authn.local.reset.url`; `LocalPasswordService.assertInviteLinkUrl()` checks that key for a caller that writes something first. The link lives as long as `authn.local.invite.ttlSeconds` (900 seconds by default): raise it when links are passed on by hand. Handing out a link vouches for the address: with `@spinajs/users`, redeeming it marks the address verified, as for a mailed invitation.

**Breaking:** `PasswordMail` and `IPasswordMail` have a new required field, `link`: the redemption link, ready to send. `@spinajs/authn-local` builds it for the mail and for `inviteLink()`. `EmailPasswordMailer` sends `link` and no longer builds one from `url`: code that calls `EmailPasswordMailer.send()` itself passes `link`. A subclass of `LocalPasswordService` that overrides the protected `issueFor()` returns `link` too.
