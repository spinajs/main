# orm-http recipes

Task-sized walkthroughs of `@spinajs/orm-http`: model-bound route arguments, nested resources, client filters, paging and sorting, and ids in request bodies resolved to rows.

| Recipe | Use it when |
| --- | --- |
| [Build create, read, update and delete routes for a model](01-build-crud-routes-for-a-model.md) | A table needs REST routes and a missing row should answer 404 with no lookup code |
| [Serve a nested resource scoped to its parent](02-scope-a-nested-resource-to-its-parent.md) | Urls like `/authors/5/articles/12` must not return another parent's rows |
| [Let clients filter a listing](03-let-clients-filter-a-listing.md) | Clients combine conditions freely, within columns and operators you chose |
| [Page, sort and include relations in a listing](04-page-sort-and-include-a-listing.md) | A list needs a capped page size, a whitelisted sort, optional relations, a total or cursor pages |
| [Resolve ids in a request body to rows](05-resolve-ids-in-a-request-body.md) | A body names other records by id or uuid and the handler needs the rows |
