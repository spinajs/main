---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#781): `@Groupable()` and `@Aggregatable(functions)` mark the columns a request may group by and measure, `query.aggregate({ groupBy, measures, order, limit })` checks a request against them and builds one `SELECT … GROUP BY` of at most 1000 rows, `readAggregateRows(rows, spec)` turns the raw rows into answer rows with numeric sums, averages and counts, and `Model.aggregateColumns()` and `Model.aggregateSchema()` give the allow-lists and the JSON schema of a request.
