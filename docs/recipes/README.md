# Recipes

Cross-package recipes: each one builds a real application feature from several SpinaJS packages, end to end.

Read a recipe top to bottom once: "What you need" lists the packages and setup, "Steps" holds the configuration and the complete code, "How it works" says which package does what and links to its docs, and "Variations" shows what else the packages can do. The code blocks are type-checked against the packages. Each recipe stands alone, but later ones assume the HTTP and ORM setup of the first and the sign-in of the second.

For a task inside one package, see the recipes of that package, for example [http recipes](../http/recipes/README.md) or [orm recipes](../orm/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Build a REST API for one resource end to end](01-build-a-rest-api.md) | You start a resource and want the model, validation, permissions and the OpenAPI document in place |
| [Sign users in and protect routes](02-sign-in-and-protect-routes.md) | Users log in with a password, keep a session cookie, and routes check who may call them |
| [Build a multi-tenant SaaS backbone](03-build-a-multi-tenant-app.md) | One app and one database serve many customers, each confined to its own rows and settings |
| [Run background jobs and scheduled work reliably](04-run-background-jobs-and-schedules.md) | Slow work leaves the request, messages commit with your transaction, and timed work runs once across replicas |
| [Accept uploads and store the files in S3](05-store-uploads-in-s3.md) | Users attach files that are checked by content, kept in a bucket and downloaded through signed links |
| [Send templated emails from a background job](06-send-templated-emails-from-jobs.md) | A job renders a PDF from a template and mails it with an HTML body, retried by the queue |
| [Make the app observable: logs, traces and metrics](07-make-the-app-observable.md) | The app goes to production and needs structured logs, exported traces, Prometheus metrics and health probes |
| [Push live updates to browsers](08-push-live-updates.md) | Open pages must see changes at once, over a WebSocket with the same session and permissions as HTTP |
| [Cache reads and keep the cache correct](09-cache-reads.md) | Hot reads should come from Redis, and every write must drop what it changed on every instance |
| [Test the app: unit, database, permission and HTTP tests](10-test-the-app.md) | You set up the test suite: fakes, a migrated test database, permission rules and contract-checked HTTP tests |
| [Ship to production: build, manifest, configuration and deploy](11-ship-to-production.md) | You deploy: per-environment config, a validated schema, the manifest, CI gates and the container image |
| [Keep an audit trail and row history for compliance](12-keep-an-audit-trail.md) | You must show who changed what and when, what a row looked like on a day, and erase personal data on request |
| [Customize a package without forking it](13-customize-a-package-without-forking.md) | One route, service or model of a package must behave differently, and package updates must keep flowing in |
| [Add custom fields to a model](14-add-custom-fields-to-a-model.md) | Users of the app define fields of their own, fill them in, and filter and sort lists by them, per tenant when there are tenants |
