---
"@spinajs/authn": minor
"@spinajs/authn-session": major
---

**Breaking** for a subclass of `DefaultSessionIssuer`: the protected `need(h)` answers `{ session, stored }` instead of the row, where `stored` holds the sign-in facts of the row. Write `const { session } = await this.need(h)`. The protected `moveTo(session, data, over)` takes only `State` and `Expiration` in `over`; `data` decides `Data`, `ExternalKey` and `Tenant` of the new row.

`rotate` and `set` throw `InvalidOperation('Unknown or expired session')` for a row without readable facts, as `elevate` and `reissue` do; `restore` never accepted such a row. `list` leaves out an empty `ip` or `userAgent`. `@spinajs/authn/contracts` exports `ListedSession`, the type of a row of `SessionIssuer.list`.
