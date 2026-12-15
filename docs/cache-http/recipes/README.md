# cache-http recipes

Task-first guides to `@spinajs/cache-http`: caching route replies per user or for everyone, answering 304 before the action runs, and keying replies by your own request context.

| Recipe | Use it when |
| --- | --- |
| [Cache a route's reply per user and drop it after writes](01-cache-a-route-per-user.md) | An expensive GET route returns JSON that depends on who asks, and writes must drop it |
| [Share one cached reply between callers](02-share-one-reply-between-callers.md) | Every visitor, or every user of a tenant, gets the same reply, also after it expires while a refresh runs |
| [Answer repeat requests with 304 before the action runs](03-answer-repeat-requests-with-304.md) | Clients revalidate a large body often and the 304 must not rebuild it |
| [Key cached replies by your own request context](04-key-replies-by-request-context.md) | The reply depends on a header, a value a middleware detected, or the build of the application |

The recipes build on [cache recipes](../../cache/recipes/README.md) and [http recipes](../../http/recipes/README.md).
