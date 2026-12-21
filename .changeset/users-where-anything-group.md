---
"@spinajs/users": patch
---

`User.query().whereAnything(identifier)` is one condition in brackets. Before, its `Uuid`, `Email` and `Login` comparisons were ORed with the other conditions of the query, so `User.query().isActiveUser().whereAnything('bob')` also returned an inactive `bob`. A number, or a string of digits, was not affected.
