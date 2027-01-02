# Tabular export

`XlsxTabularRenderer` writes rows as an `.xlsx` workbook to a stream, without a template. Use it for a plain table; for a designed report [fill a template](01-rendering-xlsx-files.md). It implements [`TabularRenderer`](../templates/10-tabular-renderers.md) for `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.

## How it works

1. Importing `@spinajs/templates-xlsx` registers `XlsxTabularRenderer` under `TabularRenderer`.
2. You pass the columns, an `AsyncIterable` of rows and an open stream to `renderRows(columns, rows, out)`.
3. It opens an `exceljs` `WorkbookWriter` on `out` and adds one sheet named `Export`.
4. It writes the header row, then one row per item. A written row is not kept as an object.
5. The promise resolves once `out` has finished. When reading a row or writing fails, or `out` closes early, it rejects and `out` is destroyed.

## Cells

| Value | Written as |
| --- | --- |
| `number`, `boolean` | A number, a boolean |
| Text | Text. `=1+1` stays text and does not run as a formula |
| `Date`, luxon `DateTime` | A date in UTC. Excel shows the day; the time is in the cell |
| `bigint` | Its digits as text, because Excel rounds a number after 15 digits |
| Another object with `toJSON()` | The result of `toJSON()` |
| Another object, an array | JSON text |
| `null`, `undefined`, a missing property | An empty cell |

## Important behaviour

- The sheet has no styles, column widths or filters.
- Excel opens at most 1 048 576 rows per sheet. The renderer does not check it.
- It does not wait for a slow reader: what `out` has not taken stays in memory. Limit the number of rows you pass.
- When the reader cancels a download, `renderRows()` rejects and stops reading `rows`.
- A number that arrives as text stays text, and a spreadsheet does not sum it. MySQL and PostgreSQL return `DECIMAL` that way; convert it with `value: (row) => Number(row.Total)`.
- Values that Excel cannot hold are not checked: `NaN`, `Infinity`, an invalid date, a date before 1900 and text over 32 767 characters.

## Examples

### Export orders to a file

```ts sample
import { createWriteStream } from 'node:fs';
import { DI } from '@spinajs/di';
import { XlsxTabularRenderer } from '@spinajs/templates-xlsx';

interface Order {
  Number: string;
  CustomerName: string;
  Total: number;
  [column: string]: unknown;
}

export async function exportOrders(orders: AsyncIterable<Order>, path: string): Promise<void> {
  const xlsx = await DI.resolve(XlsxTabularRenderer);

  await xlsx.renderRows(
    [{ key: 'Number', label: 'Order' }, { key: 'CustomerName', label: 'Customer' }, { key: 'Total' }],
    orders,
    createWriteStream(path),
  );
}
```

## Related

- [Tabular renderers](../templates/10-tabular-renderers.md): the contract, its failure rules and how to write your own.
- [Tabular export of `@spinajs/templates-csv`](../templates-csv/04-tabular-export.md): the same rows as CSV.
- [Rendering XLSX files](01-rendering-xlsx-files.md): a workbook from an Excel template.
