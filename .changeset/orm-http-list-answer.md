---
"@spinajs/orm-http": major
---

Breaking: `readList` answers `{ rows, total, offset, limit }` and no longer takes `aggregate`; `ListResponseDTO` and `listResponseSchema` are removed.

Migration:
- aggregates: before `(await readList(Order, { filter, aggregate })).aggregates`, after `await readAggregates(Order, { filter, aggregate })`
- reply schema: before `listResponseSchema('OrderList', row)`, after `listRowsSchema('OrderList', row)` for a route that answers the rows alone and sends the paging data in headers
