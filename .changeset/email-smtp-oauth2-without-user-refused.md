---
"@spinajs/email-smtp-transport": major
---

Breaking: an OAuth2 `auth` without `user` (and without `service`) on a connection without `pool`, which nodemailer used without logging in, is refused at `resolve()`: set `user`. Major: such a configuration delivered mail today through a relay that needs no login (the configured credential was never used), and it is now refused; a server that requires a login answered its first send with `530`.
