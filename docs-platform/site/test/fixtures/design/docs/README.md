# SpinaJS documentation

One folder per package under `docs/`. Each package page lists its features and links to the detail pages.

## Start here

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | `npm create spinajs`, the build and doctor loop, your first route |
| [What is new in 4.x](whats-new-4.0.md) | The manifest build, doctor, validation from types |
| [Tooling](tooling.md) | The command line, the checks and the generators |
| [Integrations](integrations/README.md) | Tools a SaaS team already runs: packages and recipes |
| [Examples](examples/README.md) | One short sample per part |

## Core

The container, configuration, and the services other packages build on.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/util`](util/README.md) | Argument checks, `TimeSpan`, resilience, caches | Core |

## HTTP and API

Controllers, routes, WebSockets, and the packages that plug into them.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/http`](http/README.md) | HTTP server, controllers, [responses](http/10-responses.md), [policies](http/13-policies.md) | Core |
| [`@spinajs/http-socket-example`](http-socket-example/README.md) | A runnable notes server on the WebSocket layer | Example |

## Mail and templates

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/templates-mjml`](template-mjml/README.md) | Responsive emails from `.mjml` files | Driver |
