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

| Example | Part | Packages |
| --- | --- | --- |
| [REST controller](03-rest-controller.md) | HTTP | `http`, `util` |
| [Controller recipes](../http/recipes/README.md) | HTTP | `http` |
| [Responsive mail](../template-mjml/README.md#quick-start) | Mail | `templates-mjml` |
