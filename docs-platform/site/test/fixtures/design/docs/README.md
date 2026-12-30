# SpinaJS documentation

**Everything SpinaJS does. Find it, read it, run it.**

SpinaJS is a TypeScript framework for Node.js backends. Every package has a page that says what it does and how to use it.

## Start here

**Two ways in.**

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | `npm create spinajs`, the build and doctor loop, your first route |
| [Tooling](tooling.md) | The command line, the checks and the generators |
| [Integrations](integrations/README.md) | Tools a SaaS team already runs: packages and recipes |
| [Examples](examples/README.md) | One short sample per part |
| [Using the docs with AI agents](ai-agents.md) | `llms.txt`, Markdown pages and the MCP server |

### Getting started

Create an app with `npm create spinajs`, run it, add a route and check it with doctor.

- [Requirements](getting-started.md#requirements)
- [Create an app](getting-started.md#create-an-app)
- [Add a route](getting-started.md#add-a-route)

### Examples

Short samples of each part of the framework, and a map of how the parts fit together.

- [How SpinaJS fits together](examples/README.md#how-spinajs-fits-together)
- [REST controller](examples/03-rest-controller.md)

## Guides

| Page | What it covers |
| --- | --- |
| [Policies](http/13-policies.md) | `BasePolicy`: who may call a route |

## What's new

- [What is new in 4.0](whats-new-4.0.md): the manifest build and validation from types

## Build and tooling

Create an app and check it.

| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/cli`](cli/README.md) | The `spinajs` bin: build, doctor, generators | Tooling |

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
