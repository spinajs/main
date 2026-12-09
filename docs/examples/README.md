# Examples

Start with how SpinaJS fits together, then open the part you need. Every sample is short and complete.

## How SpinaJS fits together

```mermaid
flowchart LR
  subgraph build["Build time"]
    code["Your code"] --> compiler["spinajs build (@spinajs/compiler, does not run your code)"]
    compiler --> manifest["app.manifest.json"]
    manifest --> artifacts["openapi.json, asyncapi.json, typed client, config types"]
  end
  subgraph boot["Boot"]
    sources["Configuration: files, env, secret stores, database"] --> container["DI container"]
    container --> bootstrappers["Bootstrappers"]
  end
  subgraph run["Run time"]
    entries["Entry points: HTTP server, sockets, queue workers, scheduler, CLI"]
    cross["Cross-cutting: authn, authz, validation, audit, tenancy, intl"]
    data["Data: ORM, fs, cache, email, templates"]
    observe["Observability: log, metrics, tracing"]
    entries --> cross --> data
    entries --> observe
  end
  manifest --> container
  bootstrappers --> entries
```

The build reads your code without running it and writes the manifest; the app reads the manifest at boot instead of scanning folders. See [What is new in 4.x](../whats-new-4.0.md#manifest-and-compiler).

### A request, end to end

1. **Server middlewares** run on every request, ordered by their `Order`: cookie parser, client address, body parsers, CSRF guard, authentication.
2. **The route** is matched; its policies and `@Access` rules run. A refusal answers 401 or 403 and the action does not run.
3. **Arguments** are read from the path, query, headers and body, converted to the parameter types and validated against the schemas derived from them.
4. **Your action** runs, with the services the container injected into the controller.
5. **The answer** is the response object the action returns (`Ok`, `Created`, `NotFound`, …), or, for a thrown error, an `application/problem+json` body.

## Examples by part

| Example | Part | Packages |
| --- | --- | --- |
| [A REST API with validation and the ORM](00-rest-api-with-the-orm.md) | End to end | `http`, `validation`, `orm`, `orm-sqlite`, `orm-http` |
| [Dependency injection](01-dependency-injection.md) | Core | `di` |
| [Configuration](02-configuration.md) | Core | `configuration`, `di` |
| [REST controller](03-rest-controller.md) | HTTP | `http`, `di`, `configuration`, `fs` |
| [Validation from types](04-validation-from-types.md) | HTTP | `http`, `cli`, `compiler` |
| [Model and query](05-model-and-query.md) | Data | `orm`, `orm-sqlite`, `orm-cli` |
| [Protect a route](06-protect-a-route.md) | Security | `authn-http`, `authz-http`, `http` |
| [Queue job](07-queue-job.md) | Background work | `queue`, `http`, `orm`, `configuration` |
| [Scheduled task](08-scheduled-task.md) | Background work | `scheduler`, `orm` |
| [Audit trail](09-audit-trail.md) | Security | `audit`, `audit-orm` |
| [Socket contract](10-socket-contract.md) | Real time | `http-socket-common`, `http-socket`, `http-socket-client` |
| [CLI command](11-cli-command.md) | Tooling | `cli` |
| [Testing an app](12-testing-an-app.md) | Tooling | `testing`, `http` |
