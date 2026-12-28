# Build a workbook with a summary sheet and one sheet per group

Render a monthly sales workbook: a summary sheet with one row per region, then one sheet per region, named after it, listing its orders with dates, amounts, a gross formula and totals. One template sheet becomes as many output sheets as there are regions.

## When to use

- A report has an overview plus a detail tab per customer, branch, project or month.
- The number of tabs depends on the data, and each tab must be named after its group.
- Each tab needs its own totals that stay live formulas in Excel.

## What you need

- Packages: `@spinajs/templates-xlsx`, `@spinajs/templates`, `@spinajs/exceptions`
- A template workbook, here `templates/sales-by-region.xlsx`, with the two sheets of step 1, in this order.
- The cell commands from [Send an Excel report as a download](01-send-an-excel-report-as-a-download.md): `##`, `FOR_EACH`, `END_LOOP`, `SUM`, `END_ROW`, `FINISH`.

## Steps

1. Build the template. The first sheet, `Summary`, is rendered once:

| Row | A | B | C | D |
| --- | --- | --- | --- | --- |
| 1 | `` #` Sales ${period} `` | `## generatedAt` (format `yyyy-mm-dd`) | `#! END_ROW` | |
| 2 | Region | Orders | Net | `#! FOR_EACH regionTotal regions` |
| 3 | `## regionTotal.name` | `## regionTotal.orderCount` | `## regionTotal.net` (format `#,##0.00`) | `#! END_LOOP regionTotal` |
| 4 | Total | `#! SUM regionTotal` | `#! SUM regionTotal` | `#! END_ROW` |
| 5 | `#! FINISH` | | | |

The second sheet, `Region`, is rendered once per item of `regions`. It must be the **last** sheet of the template:

| Row | A | B | C | D | E | F | G |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `#! FOR_EACH region regions` | | | | | | |
| 2 | `## region.name` | `#! WS_NAME region.name` | `#! END_ROW` | | | | |
| 3 | Order | Date | Customer | Net | Gross | `#! FOR_EACH order region.orders` | |
| 4 | `## order.no` | `## order.placedAt` (format `yyyy-mm-dd`) | `## order.customer` | `## order.net` (format `#,##0.00`) | `=D4*1.23` (format `#,##0.00`) | `#! END_LOOP order` | |
| 5 | Total | | | `#! SUM order` | `#! SUM order` | `#! DELETE order` | `#! END_ROW` |
| 6 | `#! FINISH region.__last` | | | | | | |

- `#! FOR_EACH region regions` in row 1 takes the **next** region each time the sheet is rendered, because the `region` loop keeps its position between sheets. The row itself stays empty in the output.
- `#! WS_NAME region.name` renames the output sheet.
- `#! FINISH region.__last` starts a new copy of the sheet while `region.__last` is false, and moves on when the last region is done.
- `#! DELETE order` clears the `order` loop, so the next region's sheet starts its orders from the first one.

2. Shape the model in code: group the rows, compute the summary values, keep numbers as numbers and dates as `Date`.

3. Render it with `renderToFile()`.

```ts sample
import '@spinajs/templates-xlsx';
import { Autoinject, DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Templates } from '@spinajs/templates';
import { join } from 'node:path';

const TEMPLATE = join(process.cwd(), 'templates', 'sales-by-region.xlsx');

interface Order {
  no: string;
  region: string;
  customer: string;
  placedAt: Date;
  net: number;
}

interface RegionSheet {
  name: string;
  orderCount: number;
  net: number;
  orders: Order[];
}

export class RegionalSalesWorkbook {
  @Autoinject(Templates)
  protected Templates: Templates;

  public async render(period: string, orders: Order[], output: string): Promise<void> {
    if (orders.length === 0) {
      throw new InvalidArgument(`No orders in ${period}, nothing to export`);
    }

    const byRegion = new Map<string, Order[]>();
    for (const order of orders) {
      byRegion.set(order.region, [...(byRegion.get(order.region) ?? []), order]);
    }

    const regions: RegionSheet[] = [...byRegion.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, list]) => ({
        name,
        orderCount: list.length,
        net: list.reduce((sum, o) => sum + o.net, 0),
        orders: list.sort((a, b) => a.placedAt.getTime() - b.placedAt.getTime()),
      }));

    await this.Templates.renderToFile(TEMPLATE, { period, generatedAt: new Date(), regions }, output);
  }
}

async function main() {
  const workbook = await DI.resolve(RegionalSalesWorkbook);

  await workbook.render(
    '2026-11',
    [
      { no: 'SO-1041', region: 'North', customer: 'Alice Smith', placedAt: new Date('2026-11-02'), net: 1200 },
      { no: 'SO-1042', region: 'South', customer: 'Bob Jones', placedAt: new Date('2026-11-03'), net: 340.5 },
      { no: 'SO-1043', region: 'North', customer: 'Carol White', placedAt: new Date('2026-11-04'), net: 89.99 },
    ],
    './out/sales-2026-11.xlsx',
  );
}

void main();
```

The output has three sheets: `Summary` with a row each for North and South and a total row, then `North` with two orders and `South` with one, each with `sum(...)` totals over its own rows.

## How it works

```mermaid
flowchart TD
  S[Summary sheet, rendered once] -->|FINISH| R1[Region sheet, first region]
  R1 -->|"FINISH region.__last is false"| R2[copy of Region sheet, next region]
  R2 -->|"FINISH region.__last is true"| Done[write the workbook]
```

- `xlsx-renderer` reads the template cell by cell. Each command cell moves the write position: `#! END_ROW` to the next row, `#! FOR_EACH` to the loop's first row, `#! END_LOOP` back to its `FOR_EACH` until the list is used up.
- A loop variable such as `region` holds the current item plus counters (`__index`, `__last`). It lives in the model for the whole render, which is why a second `FOR_EACH` over the same name continues where the first stopped, and why `#! DELETE` is needed to restart one.
- A real Excel formula in a looped row, `=D4*1.23`, has its row numbers shifted for each copy. `#! SUM order` sums the rows the `order` loop wrote in its own column.
- Styles, row heights and custom column widths are copied from the template cells to every output cell, also on the repeated sheets.

The command list is in [Rendering XLSX files](../01-rendering-xlsx-files.md#template-syntax).

## Variations

- **A formula built from the model.** A cell starting with `#= ` becomes a formula after its `${path}` values are filled in, eg. `` #= ROUND(${region.net}*${vatRate},2) ``. Cell references in it are not shifted inside loops, and it is safe only with numbers your code controls.
- **A link per row.** `#! HYPERLINK order.no order.url` writes a clickable link labelled with the order number; nothing when `order.url` is not a string.
- **A row of values across columns.** `#! DUMP_COLS region.monthlyNet` writes each item of the array into the next cell of the row, with the template cell's style. Put `#! END_ROW` in the next cell and pass at least two items: with exactly one, the text `#! END_ROW` stays in the output.
- **Your own cell command**, such as a currency formatter: see [Add a custom cell command](../02-custom-xlsx-renderer.md#add-a-custom-cell-command).
- **Rendered at night for many tenants.** Run the render in a job with the user's language and progress: [Render documents in background jobs](../../templates/recipes/05-render-in-background-jobs.md).

## Pitfalls

- **The repeated sheet is not the last one.** Repeated copies are appended at the end of the workbook, so a template sheet after it gets rendered into the wrong sheet. Keep repeated sheets last.
- **A nested loop without `#! DELETE`.** The second region's sheet continues the first region's `order` loop, finds no item, and gets no orders, `console.warn` lines and stray template text.
- **Empty groups.** A region with no orders, or an empty `regions` list, renders wrong: template text stays behind or a total gets an empty range, as with an empty loop in [Send an Excel report as a download](01-send-an-excel-report-as-a-download.md#pitfalls). Refuse an empty export, as the sample does; groups built from the rows themselves are never empty.
- **Sheet names.** A name with `:` throws, so replace it in the model. `WS_NAME` replaces `\ / * [ ] ?` with `.`, keeps the last 31 characters of a long name and adds ` <index>` when the name is taken, also by a template sheet: `#! WS_NAME Summary` on a sheet already called `Summary` gives `Summary 0`. Name fixed sheets in the template instead.
- **User text in a `#=` cell.** `#=` puts the value into the formula as it is: a customer name like `0)+HYPERLINK("http://...` becomes part of a live formula. Use `##` for user text; it always writes a text cell.
- **Objects with a `formula` key.** `exceljs` turns a model value like `{ formula: '...' }` into a formula, and `{ text, hyperlink }` into a link. Map request data to plain fields before it reaches the model.
- **Very large workbooks.** The whole workbook is built in memory and written in one go; there is no streaming. For millions of plain rows, export CSV with [`@spinajs/templates-csv`](../../templates-csv/01-rendering-csv.md).

## See also

- [Rendering XLSX files](../01-rendering-xlsx-files.md)
- [Extending the renderer](../02-custom-xlsx-renderer.md)
- [Send an Excel report as a download](01-send-an-excel-report-as-a-download.md)
- [Change or replace a shipped engine](../../templates/recipes/04-change-a-shipped-engine.md)
