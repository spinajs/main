---
"@spinajs/authz-rbac": patch
---

The database stores of the assignments, rules and links page their lists with `paginate()` of `@spinajs/orm`. The rows, their order, `total` and the limits do not change.

The text of `next` changes. A `next` that an application read before the update and sends as `after` afterwards is refused once, with `invalid_page` on `page.after`: read the list again from its first page. Cursors of the holders list and of the memory stores stay valid.

A page with `limit: 0` answers the `total` without a look at `after`, and a page without `limit` or `offset` is refused as `invalid_page`.
