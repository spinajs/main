---
'@spinajs/orm': major
---

`where({ ... })` (and `orWhere()`, `andWhere()`, `whereObject()`) throws `InvalidArgument` for an object that has keys, all of them `undefined`. Such an object added no condition, so `where({ OwnerId: user?.Id })` without a user listed every row, and a delete or update narrowed by it reached every row its other conditions matched. An object with at least one defined value, `{}` and a relation key's object (`{ Customer: { Country: undefined } }`) keep their meaning.
