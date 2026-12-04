# http recipes

Task-by-task guides to `@spinajs/http`: building a JSON API, errors, access control, files, rate limits, retries and running under load.

| Recipe | Use it when |
| --- | --- |
| [Build a validated JSON API for one resource](01-build-a-json-api.md) | You start a REST endpoint with list, read, create, update and delete routes |
| [Return consistent API errors](02-return-consistent-errors.md) | Services refuse things and clients need one error shape, a fitting status and stable codes |
| [Guard routes with policies and route middlewares](03-guard-routes-with-policies-and-middlewares.md) | Only some callers may use a route, or code must run around every call of a controller |
| [Accept and store file uploads](04-accept-file-uploads.md) | Users attach files, checked by content and stored in a file provider |
| [Serve files and generated downloads](05-serve-files-and-downloads.md) | Clients download or stream stored files, or get an export built per request |
| [Rate-limit expensive routes](06-rate-limit-routes.md) | One client must not flood a form or starve others of an expensive route |
| [Make a create route safe to retry](07-make-create-safe-to-retry.md) | Clients retry after a lost answer and a create must not run twice |
| [Stay responsive under load, in maintenance and on shutdown](08-stay-responsive-under-load.md) | You need request deadlines, load shedding, a maintenance switch and graceful stops |
