---
"@spinajs/authz-http-admin": major
"@spinajs/authz": minor
---

Breaking: the admin lists (`GET /authz/assignments`, `holders`, `links`, `rules`, `policies` and `scopes/:type/:id/attributes`) answer a plain array. The total travels in `X-Total-Count`. A page asked for with an `offset` also sends `Content-Range` and `Link` to the first, previous, next and last page. A page asked for with `after`, and a first page without an `offset`, send `Link rel="next"` with the cursor while more rows follow; send `offset=0` to page by number. The `AuthzAdminPage` schema is removed. The protected `list()` of `AuthzAdminController` takes the page of the request as a required fourth parameter and returns a `PagedOk` or `CursorOk` reply. `@spinajs/authz` exports `ADMIN_DEFAULT_PAGE`.

Migration:
- before `res.body.items`, `res.body.total`, `res.body.next`
- after `res.body`, `Number(res.headers.get('X-Total-Count'))`, the `rel="next"` target of `res.headers.get('Link')`, a path to resolve against the address called (`new URL(target, res.url)`); ask for the first page without an `offset` to page by cursor
