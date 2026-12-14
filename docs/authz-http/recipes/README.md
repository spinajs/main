# authz-http recipes

Task-first guides to authorization on HTTP routes: field filtering, checks on the record a route works on, filtered lists, explaining a 403 and telling the client what it may do. Route guards with plain policies are in [Guard routes with policies and route middlewares](../../http/recipes/03-guard-routes-with-policies-and-middlewares.md).

| Recipe | Use it when |
| --- | --- |
| [Show each caller only the fields they may read and write](01-filter-fields-by-grant.md) | Roles see different fields of one record, or may change only some of them |
| [Check the record a route works on](02-check-the-record-a-route-works-on.md) | A route reads, changes or creates one record and grants depend on that record or its parent |
| [List only the rows the caller may see](03-list-only-what-the-caller-may-see.md) | A list route must return only permitted rows, with per-row flags and field sets |
| [Explain a 403 from an `@Access` route](04-explain-a-403.md) | A route denies and you need to know which rule stopped the caller |
| [Show only the actions the caller may take](05-show-only-allowed-actions.md) | A client hides buttons and fields the caller would only get a 403 for |
