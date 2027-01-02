# @spinajs/templates-xlsx

For editing this package. Behaviour and API: [docs/templates-xlsx/README.md](../../docs/templates-xlsx/README.md). The
cell commands come from the `xlsx-renderer` package, so a change of its version can change the output of every template.

## Test

From `packages/templates-xlsx` (the tests build paths from the working directory):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/templates.test.ts --grep "<name>" --bail`.

## Invariants

- **One `new Renderer()` per call.** Do not move it to a field: `XlsxRenderer` is a singleton, and the pool of a
  `Renderer` keeps one instance of each cell class, which concurrent renders would share.
- **Resolve with `resolveLocalPath()`, then check with `existsSync()`.** `xlsx-renderer` reads a local file only, and
  the check gives `IOFail` instead of an error from `exceljs`.
- **`render()` rejects with `NotSupported`.** The result of `render()` is a string; a workbook is binary. The documented
  way to get it in memory is a subclass that returns base64.
- **`XlsxTabularRenderer` builds one `WorkbookWriter` per call**, for the same reason: it is a singleton.
- **`renderRows()` waits for `finished(out)` as well.** `WorkbookWriter.commit()` never settles when `out` closes without an
  error, as on a cancelled download. The row loop checks `out.destroyed`, or it would read every row after that.
