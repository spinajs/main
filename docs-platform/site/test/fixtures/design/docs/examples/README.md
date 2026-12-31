# Examples

Start with how SpinaJS fits together, then open the part you need. Every sample is short and complete.

## How SpinaJS fits together

Your code is read once at build time, wired at boot, and served at run time. One container holds it all. [Read the core concepts](../getting-started.md)

### Build time

1. **Your code**: controllers · models · jobs · commands · config
2. **`spinajs build`**: `@spinajs/compiler`, never runs your code
3. **`app.manifest.json`**: services · routes · models · schedules · contracts
   - openapi.json · asyncapi.json · typed client · config types

### Boot

1. ***DI container***: `@spinajs/di`, one registry, lifetimes, child scopes
2. **Bootstrappers**: the startup hooks of the packages
3. **Configuration**: files · env · secret stores · database

### Run time

- **Entry points**: HTTP server · Sockets · Queue workers · Scheduler · CLI
- **Cross-cutting**: Authn · Authz · Validation · Audit · Tenancy · Intl
- **Data**: ORM · fs · Cache · Email · Templates
- **Observability**: Log · Metrics · Tracing

### A request, end to end

1. Request
2. Server middlewares
3. Route + policies
4. Arguments: convert, validate
5. ***Your action***
6. Services from DI
7. Response or problem+json

## Examples by part

| Example | What it shows | Part | Packages |
| --- | --- | --- | --- |
| [REST controller](03-rest-controller.md) | Routes, arguments converted to their types, and response objects | HTTP | `http`, `util` |
| [Controller recipes](../http/recipes/README.md) | A row without a sample | HTTP | `http` |
| [Responsive mail](../template-mjml/README.md#quick-start) | One mail template for every client, compiled to `.html` | Mail | `templates-mjml` |

## The code at a glance

### [REST controller](03-rest-controller.md)

```ts
@Get(':id')
public get(@Param() id: number) {
  const user = USERS.find((u) => u.id === id);
  return user ? new Ok(user) : new NotFound({ message: `no user ${id}` });
}
```

### [Responsive mail](../template-mjml/README.md#quick-start)

```ts
await templates.renderToFile('welcome.mjml', { name: 'Ada' }, 'welcome.html');
```

## Recipes

To build a whole feature from several packages, follow a [recipe](../http/recipes/README.md).
