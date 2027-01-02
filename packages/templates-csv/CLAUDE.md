# @spinajs/templates-csv

For editing this package. Behaviour and API: [docs/templates-csv/README.md](../../docs/templates-csv/README.md).

## Test

From `packages/templates-csv`:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/templates.test.ts --grep "<name>" --bail`.

## Invariants

- **The template argument is only a name.** `render()` never opens it; callers pass names of files that do not exist.
- **The model's `fields` are spread after `templates.csv`.** The other order lets a config key replace the columns of
  every export.
- **Cell text changes only in the `string` formatter.** json2csv builds its `header`, `object` and `symbol` formatters from
  it, so `escapeFormulas` covers them there. A pass over the rows or the output would quote or prefix twice.
- **`escapeFormulas` prefixes first, then calls the `string` formatter of the application.** The other order puts the `'`
  outside the quotes.
- **`CsvTabularRenderer` and `Csv` get their json2csv options from `parserOptions()`**, so they escape the same characters.
  An export has escaping forced on.
- **`renderToFile()` writes after the render ended**, so a failed export keeps the file that was there.
- **`renderToFile()` calls `this.render()`.** Documented subclasses override `render()` only.
