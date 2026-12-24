# Send an Excel report as a download

Design the report once in Excel, with its column widths, number formats and formulas, and let a controller fill it with data and send the `.xlsx` file to the browser. The workbook keeps everything the designer set up; your code only supplies the rows.

## When to use

- Users click "Export to Excel" and expect a formatted workbook, not a raw CSV.
- Accountants want real numbers and dates they can sum and filter, plus totals that are live formulas.
- Someone who is not a developer should be able to change the report's look in Excel, without touching code.

## What you need

- Packages: `@spinajs/templates-xlsx`, `@spinajs/templates`, `@spinajs/http`, `@spinajs/fs`
- A template workbook, here `templates/sales-report.xlsx`, laid out as in step 1.
- A local file provider for the rendered files, in `fs.providers` ([Store files by purpose with named providers](../../fs/recipes/01-named-providers.md)):

```ts title="src/config/exports.ts"
import { join } from 'node:path';

export default {
  fs: {
    providers: [{ service: 'fsNative', name: 'xlsx-exports', basePath: join(process.cwd(), 'data', 'xlsx-exports') }],
  },
};
```

## Steps

1. Build the template in Excel. Every command is the whole text of one cell. Set number formats, fonts, borders and column widths on the cells as you want them in the output.

| Row | A | B | C | D | E |
| --- | --- | --- | --- | --- | --- |
| 1 | `` #` Sales ${month} `` | `## generatedAt` (format `yyyy-mm-dd hh:mm`) | `#! END_ROW` | | |
| 2 | Region | Orders | Net | Gross | `#! FOR_EACH row rows` |
| 3 | `## row.region` | `## row.orders` | `## row.net` (format `#,##0.00`) | `=C3*1.23` (format `#,##0.00`) | `#! END_LOOP row` |
| 4 | Total | `#! SUM row` | `#! SUM row` | `#! SUM row` | `#! END_ROW` |
| 5 | `#! FINISH` | | | | |

- `#! FOR_EACH row rows` ends the header row; row 3 is repeated once per item of `rows`, and `#! END_LOOP row` ends it. This gives one output row per item, with no blank rows between them.
- `=C3*1.23` is a normal Excel formula. Its row number moves with each copy, so row 4 of the output gets `=C4*1.23`.
- `#! SUM row` writes `sum(...)` over the rows the `row` loop produced, in its own column.
- Every other row ends with `#! END_ROW`, and the sheet ends with `#! FINISH`.

2. Import `@spinajs/templates-xlsx` once, so its renderer joins the `Templates` list.

3. In the action, render into the export provider under a unique name and return a `FileResponse` that deletes the file once it is sent.

```ts sample
import '@spinajs/templates-xlsx';
import { Autoinject } from '@spinajs/di';
import { getFs } from '@spinajs/fs';
import { BaseController, BasePath, FileResponse, Get, Query } from '@spinajs/http';
import { Templates } from '@spinajs/templates';
import { join } from 'node:path';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SALES_TEMPLATE = join(process.cwd(), 'templates', 'sales-report.xlsx');

interface SalesRow {
  region: string;
  orders: number;
  net: number;
}

async function salesByRegion(month: string): Promise<SalesRow[]> {
  console.log(`loading sales for ${month}`);
  return [
    { region: 'North', orders: 42, net: 12840.5 },
    { region: 'South', orders: 17, net: 4310 },
  ];
}

@BasePath('reports')
export class SalesReportController extends BaseController {
  @Autoinject(Templates)
  protected Templates: Templates;

  /** GET /reports/sales.xlsx?month=2026-11 */
  @Get('sales.xlsx', { month: { type: 'string', pattern: '^\\d{4}-\\d{2}$' } })
  public async sales(@Query(null, { required: true }) month: string) {
    const exports = getFs('xlsx-exports');
    const name = exports.tmpname('.xlsx');
    const rows = await salesByRegion(month);

    await this.Templates.renderToFile(SALES_TEMPLATE, { month, generatedAt: new Date(), rows }, exports.resolvePath(name));

    return new FileResponse({
      provider: 'xlsx-exports',
      path: name,
      filename: `sales-${month}.xlsx`,
      mimeType: XLSX_MIME,
      deleteAfterDownload: true,
    });
  }
}
```

4. Try it:

```sh
curl -OJ 'localhost:3000/reports/sales.xlsx?month=2026-11'   # saved as sales-2026-11.xlsx
```

## How it works

```mermaid
sequenceDiagram
  participant Ctrl as SalesReportController
  participant T as Templates
  participant X as XlsxRenderer
  participant Disk as xlsx-exports
  participant FR as FileResponse
  Ctrl->>T: renderToFile(sales-report.xlsx, model, local path)
  T->>X: first renderer with Extension .xlsx
  X->>X: load template, run cell commands against the model
  X->>Disk: write the workbook
  Ctrl->>FR: return FileResponse(deleteAfterDownload)
  FR->>Disk: send as attachment, then delete
```

- `Templates.renderToFile()` picks `XlsxRenderer` by the `.xlsx` extension. The renderer checks that the template exists (`IOFail` otherwise), fills it with `xlsx-renderer` and writes it with `exceljs`, creating the output folder when needed.
- A `##` cell writes the model value with its JavaScript type: a `number` becomes a number cell, a `Date` a date cell, a `string` a text cell. The cell keeps the template's style, so the number format you set in Excel applies to the data.
- A string is stored as text even when it starts with `=`, `+`, `-` or `@`, so a customer name like `=HYPERLINK(...)` is shown, not run. A CSV export needs extra care for this; an `##` cell does not. [Build a workbook with a summary sheet and one sheet per group](02-build-a-workbook-with-one-sheet-per-group.md#pitfalls) lists the two ways a formula can still get in.
- `FileResponse` sends the file with `Content-Disposition: attachment` and the `filename` you give, then removes it because of `deleteAfterDownload`.

The flow, the full command table and the limits are in [Rendering XLSX files](../01-rendering-xlsx-files.md). The response options are in [Serve files and generated downloads](../../http/recipes/05-serve-files-and-downloads.md).

## Variations

- **Template in file storage.** Pass an `fs://<provider>/<path>` URI as the template; the renderer downloads it to a local copy before rendering. See [Keep templates in storage and edit them without a restart](../../templates/recipes/02-templates-in-storage.md).
- **A template file without the `.xlsx` extension.** `templates.compileToFile(path, 'xlsx', model, output)` picks the engine by type instead.
- **Bytes instead of a file**, for a mail attachment or an API body: render to a file and read it back, as in the [invoice export example](../01-rendering-xlsx-files.md#export-an-invoice-list-as-an-excel-attachment), or add a `render()` that returns base64, as in [Return the workbook from `render()`](../02-custom-xlsx-renderer.md#return-the-workbook-from-render).
- **A large or slow export.** Render it in a job and let the user download it later. See [Render documents in background jobs](../../templates/recipes/05-render-in-background-jobs.md).
- **Plain data for other tools.** When the consumer is a script or an import, not a person, [`@spinajs/templates-csv`](../../templates-csv/01-rendering-csv.md) builds a CSV from the same rows without a template file.

## Pitfalls

- **A row without `#! END_ROW`.** The renderer moves to the next row only on `#! END_ROW`, `#! FOR_EACH` or `#! END_LOOP`. Without one it walks the rest of the columns, stops there, and the rows below keep their template text, with no error.
- **An empty list.** With `rows: []` the rows below the loop move up, but the old template rows stay underneath them, and `#! SUM row` gets an empty range. Answer "no data" before rendering, or always pass at least one row.
- **Numbers as strings.** `net: '12840.50'` becomes a text cell: the number format does not apply and `SUM` skips it. Pass `number` and `Date` values and let the template format them.
- **Missing values.** An undefined path writes an empty cell and prints a `console.warn`, outside the SpinaJS logger. Check the model shape in a test.
- **`render()` instead of `renderToFile()`.** `XlsxRenderer` rejects `render()` and `compile()` with `NotSupported`.
- **Loop items must be objects.** `FOR_EACH` copies each item's fields into the loop variable, so `## row` over a list of plain numbers writes the loop's bookkeeping object instead of the number. Wrap them, `{ value: 42 }`, and read `## row.value`.

## See also

- [Rendering XLSX files](../01-rendering-xlsx-files.md)
- [Build a workbook with a summary sheet and one sheet per group](02-build-a-workbook-with-one-sheet-per-group.md)
- [Render a template to a string or a file](../../templates/recipes/01-render-a-template.md)
- [Serve files and generated downloads](../../http/recipes/05-serve-files-and-downloads.md)
