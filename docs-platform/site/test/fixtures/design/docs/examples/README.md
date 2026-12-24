# Examples

Start with how SpinaJS fits together, then open the part you need. Every sample is short and complete.

## How SpinaJS fits together

```mermaid
flowchart LR
  code["Your code"] --> compiler["spinajs build"]
  compiler --> manifest["app.manifest.json"]
  manifest --> container["DI container"]
  container --> entries["HTTP server, sockets, workers"]
```

## Examples by part

| Example | What it shows | Part | Packages |
| --- | --- | --- | --- |
| [REST controller](03-rest-controller.md) | Routes, arguments converted to their types, and response objects | HTTP | `http`, `util` |
| [Controller recipes](../http/recipes/README.md) | A row without a sample | HTTP | `http` |
| [Responsive mail](../template-mjml/README.md#quick-start) | One mail template for every client, compiled to `.html` | Mail | `templates-mjml` |

## The code at a glance

Short extracts from the examples above. Imports and surrounding code are left out.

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
