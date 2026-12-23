# @spinajs/templates-csv

For editing this package. Behaviour and API: [docs/templates-csv/README.md](../../docs/templates-csv/README.md).

## Test

From `packages/templates-csv`:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/templates.test.ts --grep "<name>" --bail`.

## Invariants

- **The template argument is only a name.** `render()` never opens it; callers pass names of files that do not exist.
- **The model's `fields` are spread after `templates.csv`.** The other order lets a config key replace the columns of
  every export.
- **Quoting and escaping belong to json2csv and the `formatters` of the application.** Do not change cell text in `Csv`:
  a second pass quotes or prefixes twice, because the documented `string` formatter replaces the default one.
- **`renderToFile()` writes after the render ended**, so a failed export keeps the file that was there.
- **`renderToFile()` calls `this.render()`.** Documented subclasses override `render()` only.
