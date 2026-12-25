---
"@spinajs/log": patch
---

`scalarContext()` stands in one file for the Node and the browser entry. The control characters U+0080 to U+009F in a `Principal` or `Tenant` id are escaped too.
