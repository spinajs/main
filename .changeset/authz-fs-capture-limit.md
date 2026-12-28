---
"@spinajs/orm": patch
"@spinajs/authz-fs": patch
"@spinajs/authz-rbac": patch
"@spinajs/authz-rebac": patch
---

`@spinajs/authz-fs`: deleting the file permissions of a large folder works with a history on `fs_acl` and a `db.WriteCapture.MaxRows` below 500; it was refused with `WriteCaptureLimitExceeded`. `@spinajs/orm` exports `captureBatch(size)`, which returns `size` or `MaxRows` when that is lower.
