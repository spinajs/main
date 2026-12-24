# Tooling

Everything around your code: the command line, the checks and the generators. All of them read one file, `app.manifest.json`.

## Build and check

| Tool | What it does |
| --- | --- |
| `spinajs build` | Analyzes the app and writes `app.manifest.json` |
| `spinajs doctor` | Reports wiring mistakes that would otherwise be a 500 at runtime |

```sh
spinajs doctor --format github
```

## Generate

| Command | Writes |
| --- | --- |
| `spinajs generate:openapi` | `openapi.json`, OpenAPI 3.1 |
| `spinajs generate:client` | `src/generated/client.ts`, a typed HTTP client |

## In CI

```yaml title=".github/workflows/build.yml"
- run: npm run build
- run: npx spinajs build
- run: npx spinajs doctor --format github
```
