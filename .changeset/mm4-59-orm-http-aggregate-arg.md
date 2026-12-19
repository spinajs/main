---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#783): `@Aggregate(Model)` reads a route's `aggregate` argument from the query string or the body as JSON and validates it, as the exported `AggregateDTO`, against the model's `@Groupable` / `@Aggregatable` allow-lists or an `IAggregateColumns` you pass, answering 400 for invalid JSON or a request outside them and `undefined` when the request sends none.
