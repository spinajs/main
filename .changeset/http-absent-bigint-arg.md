---
"@spinajs/http": major
---

A `bigint` route argument with no value is `undefined`, as a `number` argument is. This covers a missing query key or header, a body without its field, `null`, and an empty text. Before, the request answered 400 "Argument '<name>' is not a valid integer", because `BigInt(null)` throws, and an empty text read as `0n`. A value that is not an integer still answers 400. Declare `{ required: true }` to refuse an absent value with 400 "Parameter '<name>' is required". See "An absent `bigint` argument is absent" in the 4.0 upgrade guide.
