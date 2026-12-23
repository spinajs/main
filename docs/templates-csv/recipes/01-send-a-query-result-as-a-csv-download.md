# Send a query result as a CSV download

A user clicks "Export" on an order list and expects a file in the Downloads folder. Query the rows with the ORM, turn them into CSV with `Templates` and `@spinajs/templates-csv`, and answer with a small `Response` class that sends the text as an attachment.

## When to use

- An admin page or an API offers "Download as CSV" for the rows it lists.
- The export is built per request from fresh data and never stored.
- You want column names, order and formatting in one place in code, not in a template file.

## What you need

- Packages: `@spinajs/templates-csv`, `@spinajs/templates`, `@spinajs/http`, `@spinajs/orm` with a driver, `luxon`
- A connection and a model, as in [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md)

## Steps

1. Import `@spinajs/templates-csv` once in your entry file, before anything resolves `Templates`. The import registers the `Csv` renderer for the `.csv` extension.
2. Write a `Response` subclass that awaits the CSV text and sends it with `Content-Type: text/csv` and `Content-Disposition: attachment`.
3. In the action, query the rows and describe the columns with `fields`. A string is a property name and the header label; an `ICsvField` object sets the label, and its `value` may be a function of the row.
4. Pass the render promise to the response. `prepareResponse()` awaits it, so a failed query or render goes to the error handler like any other error.

```ts sample
import '@spinajs/templates-csv';
import { Autoinject } from '@spinajs/di';
import { BaseController, BasePath, Get, Query, Response } from '@spinajs/http';
import { Connection, CreatedAt, Model, ModelBase, Primary } from '@spinajs/orm';
import { Templates } from '@spinajs/templates';
import { ICsvField } from '@spinajs/templates-csv';
import * as express from 'express';
import { DateTime } from 'luxon';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public Number: string;

  public CustomerName: string;

  public Status: string;

  public Total: number;

  @CreatedAt()
  public CreatedAt: DateTime;
}

export class CsvDownload extends Response<string> {
  constructor(
    csv: Promise<string>,
    protected Filename: string,
  ) {
    super(csv);
  }

  public async execute(_req: express.Request, res: express.Response): Promise<void> {
    const csv = (await this.prepareResponse()) as string;

    res.status(200);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(this.Filename)}`);
    res.send(csv);
  }
}

const ORDER_COLUMNS: Array<string | ICsvField> = [
  { label: 'Order', value: 'Number' },
  { label: 'Customer', value: 'CustomerName' },
  { label: 'Created', value: (order: Order) => order.CreatedAt.toISODate() },
  { label: 'Total', value: 'Total' },
];

@BasePath('orders')
export class OrderExportController extends BaseController {
  @Autoinject(Templates)
  protected Templates: Templates;

  /** GET /orders/export.csv?status=paid */
  @Get('export.csv', { status: { type: 'string', pattern: '^(open|paid|cancelled)$' } })
  public export(@Query(null, { required: true }) status: string) {
    return new CsvDownload(this.ordersCsv(status), `orders-${status}.csv`);
  }

  private async ordersCsv(status: string): Promise<string> {
    const orders = await Order.where('Status', status).orderBy('Id');

    // The name only picks the renderer by its extension; no file is read.
    return await this.Templates.render('orders-export.csv', { fields: ORDER_COLUMNS, data: orders });
  }
}
```

5. Try it:

```sh
curl -OJ 'localhost:3000/orders/export.csv?status=paid'   # saved as orders-paid.csv
```

```text
"Order","Customer","Created","Total"
"FV/2026/0042","ACME","2026-11-03",1230
"FV/2026/0043","Kowalski & Sons","2026-11-04",99.9
```

## How it works

- `Templates.render()` picks the first renderer whose `Extension` equals `path.extname('orders-export.csv')`, which is `Csv`. It never opens the file named by the template.
- `Csv.render()` checks that `fields` is an array and `data` is not `null`, then builds a json2csv `AsyncParser` with the `templates.csv` options and your `fields`, and resolves with the whole CSV as one string.
- Each cell is read straight from the row object: `row[field]` for a name, a lodash path for `customer.name`, your function for a function `value`. Strings are quoted, numbers stay bare, `null` and `undefined` give an empty cell.
- `CsvDownload.execute()` writes the answer itself; route middlewares still see it in `onAfter`.

Details: [Rendering CSV](../01-rendering-csv.md), [HTTP responses](../../http/10-responses.md).

## Variations

- **Read the rows in batches.** `data` may be an object-mode `Readable`. Wrap an ORM stream so the models are loaded a batch at a time; the CSV text is still built as one string.

  ```ts
  import { Readable } from 'stream';
  import { finished } from 'stream/promises';

  const data = Readable.from(Order.where('Status', status).orderBy('Id').stream({ batchSize: 500 }));
  // `finished()` rejects when a query fails half way; the render alone would not
  const [csv] = await Promise.all([this.Templates.render('orders-export.csv', { fields: ORDER_COLUMNS, data }), finished(data)]);
  return csv;
  ```

  See [Page and stream large result sets](../../orm/recipes/06-page-and-stream-large-results.md).
- **Fill empty cells.** `{ label: 'Customer', value: 'CustomerName', default: 'n/a' }` writes `n/a` when the value is missing; `templates.csv.defaultValue` does it for every column.
- **Write a file instead.** For a nightly export, `templates.renderToFile('orders-export.csv', model, './exports/orders.csv')` creates the folder and writes UTF-8; serve it later with `FileResponse` ([Serve files and generated downloads](../../http/recipes/05-serve-files-and-downloads.md)).
- **Spreadsheet users.** Add a BOM, `;` and a decimal comma: [Make CSV exports open correctly in Excel](02-make-csv-exports-open-correctly-in-excel.md).

## Pitfalls

- **A type-only import registers nothing.** `import { ICsvField } from '@spinajs/templates-csv'` alone is erased by TypeScript, and `render()` throws `No renderer for file`. Keep the bare `import '@spinajs/templates-csv'`.
- **The whole file is held in memory.** `Csv` returns one string, also with a stream as `data`. For exports of hundreds of megabytes, replace the renderer with one that writes row by row: [Replace the CSV renderer](../03-csv-renderer-service.md#replace-the-csv-renderer).
- **Model rules such as `@Hidden()` do not apply.** `Csv` reads properties, not `dehydrate()` output. Only list columns the user may see.
- **Header labels are the field names as written.** A path field gives a header `"customer.name"`; use `{ label, value }` for readable headers.
- **Text typed by users.** A cell that starts with `=`, `+`, `-` or `@` runs as a formula in a spreadsheet. Set the `string` formatter from [Make CSV exports open correctly in Excel](02-make-csv-exports-open-correctly-in-excel.md).
- **The line ending depends on the host.** Without `templates.csv.eol`, Windows writes `\r\n` and Linux `\n`. Pin it for files that leave the server.

## See also

- [Rendering CSV](../01-rendering-csv.md)
- [CSV format options](../02-csv-format-options.md)
- [Render a template to a string or a file](../../templates/recipes/01-render-a-template.md)
- [Serve files and generated downloads](../../http/recipes/05-serve-files-and-downloads.md)
