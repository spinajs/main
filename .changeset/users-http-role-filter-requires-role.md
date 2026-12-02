---
"@spinajs/users-http": major
---

The `Role` filter of `GET /users` refuses a value, or a member of a list, that is not a non-empty string (`null`, `''`, `'   '`, a number, a boolean) with `InvalidArgument` (`Operator '<op>' for column 'Role' takes one or more role names`, a `400`). Before, it searched a role of that name, which nobody holds: `neq` and `nin-set` listed every user, `eq` and `in-set` none. An empty list keeps its `400` with this message. A valid role name, and one nobody holds, filter as before. Breaking: a request that returned a list now answers 400; send role names.
