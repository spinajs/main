---
"@spinajs/orm": patch
---

`whereExist()` and `whereNotExists()` with a callback on a many-to-many relation no longer count a soft-deleted or archived target. The same holds for the forms built on them: a relation column under `orWhere('Tags.Name', ...)` and `where({ Tags: [{ Name: 'x' }] })`. `whereExist()` can therefore match fewer rows and `whereNotExists()` more, also in an `update()` or a `destroy()` narrowed by one of them: `Post.destroy().whereNotExists('Tags', callback)` now also deletes posts whose only matching tag is soft-deleted or archived. Has-many and belongs-to relations and `populate()` already skipped such targets. `whereExist('Tags')` without a callback still tests the links alone.
