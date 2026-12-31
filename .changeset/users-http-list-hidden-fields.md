---
"@spinajs/users-http": major
---

`GET /users` answers `400` to a filter on a field the caller's `users:read` grant does not read, and to an `order` on such a field other than the default `CreatedAt` (`Column 'Email' is not answered by this list, so it cannot be filtered on`), nested filter groups included. Before, a field set limited the answer only. The `Role` filter needs the field `Role` in the grant, the `user:niceName` filter needs `Metadata.Value`. A grant without a field set, and a list sorted by the default `CreatedAt`, work as before. Breaking: when a role with a field set filters or sorts by another field, add that field to its read fields, or drop the condition from the request.
