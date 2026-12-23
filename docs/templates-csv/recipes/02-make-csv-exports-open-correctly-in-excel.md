# Make CSV exports open correctly in Excel

Excel opens a default CSV export with broken Polish letters, every row in one column, and `19.9` read as a date in some locales. Set the `templates.csv` options once: a UTF-8 BOM, `;` as the delimiter, `\r\n` line endings and a decimal-comma formatter. A custom `string` formatter also stops a cell like `=HYPERLINK(...)` from running as a formula.

## When to use

- Your users open exports by double-clicking them in Excel, often with a locale that uses a decimal comma.
- Exported text contains non-ASCII characters (`ł`, `ü`, `€`).
- Cells hold text typed by users, who may start it with `=`, `+`, `-` or `@`.

## What you need

- Packages: `@spinajs/templates-csv`, `@spinajs/templates`, `@spinajs/configuration`
- A config file in JS or TS: a JSON source cannot carry the formatter functions. See [`@spinajs/configuration`](../../configuration/README.md).

## Steps

1. Add the `templates.csv` section to a config file of the app. `Csv` spreads it into the json2csv parser options on every render.

```ts sample
// config/templates.ts
const FORMULA_START = /^[=+\-@\t\r]/;

export default {
  templates: {
    csv: {
      // Excel reads a file as UTF-8 only when it starts with a BOM
      withBOM: true,
      delimiter: ';',
      eol: '\r\n',
      formatters: {
        number: (value: number) => `${value}`.replace('.', ','),

        // Replaces the default string formatter, so it must quote and escape itself.
        string: (value: string) => {
          const text = FORMULA_START.test(value) ? `'${value}` : value;
          return `"${text.replace(/"/g, '""')}"`;
        },
      },
    },
  },
};
```

2. Render as usual. No call site changes: every `.csv` render in the app now uses these options.

```ts sample
import '@spinajs/templates-csv';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';

interface Payment {
  payer: string;
  title: string;
  amount: number;
}

async function paymentsForAccounting(payments: Payment[]): Promise<string> {
  const templates = await DI.resolve(Templates);

  return await templates.render('payments.csv', {
    fields: [
      { label: 'Payer', value: 'payer' },
      { label: 'Title', value: 'title' },
      { label: 'Amount', value: 'amount' },
    ],
    data: payments,
  });
}

void paymentsForAccounting([
  { payer: 'Zażółć Sp. z o.o.', title: 'FV/2026/0042', amount: 1230.5 },
  { payer: 'Mallory', title: '=HYPERLINK("http://evil.example","Refund")', amount: -15 },
]).then((csv) => console.log(csv));
// <BOM>"Payer";"Title";"Amount"
// "Zażółć Sp. z o.o.";"FV/2026/0042";1230,5
// "Mallory";"'=HYPERLINK(""http://evil.example"",""Refund"")";-15
```

The `'` prefix makes Excel show the title as text instead of running it. `-15` is a number, so it never reaches the `string` formatter and stays a number.

## How it works

- `Csv.Options` is a `@Config('templates.csv')` getter, read again on every `render()`. A changed section applies from the next render, without a restart.
- `Csv.render()` passes `{ ...templates.csv, fields: model.fields }` to json2csv. Options you do not set keep json2csv defaults: `,`, the host's line ending, no BOM.
- json2csv picks a formatter by `typeof` the cell value. `number` cells go to your `number` formatter, strings to your `string` formatter. The header row and JSON-encoded `object` cells also use the `string` formatter unless you give `header` or `object` their own.
- `withBOM` puts `U+FEFF` at the start of the text. `res.send()` and `renderToFile()` write UTF-8, so the file starts with the bytes `EF BB BF`.

All keys and defaults: [CSV format options](../02-csv-format-options.md).

## Variations

- **Keep a plain CSV for other systems.** `templates.csv` applies to every `.csv` render. When an integration needs standard CSV while people get the Excel dialect, register a `Csv` subclass with its own `Type` and config section and call it with `compile(name, 'excel-csv', model)`: [A renderer reachable only by type](../03-csv-renderer-service.md#a-renderer-reachable-only-by-type).
- **Fixed decimals.** `number: (value: number) => value.toFixed(2).replace('.', ',')` writes `1230,50`, but also turns integer columns such as IDs into `42,00`. Format money in a field function instead: `{ label: 'Amount', value: (p: Payment) => p.amount.toFixed(2).replace('.', ',') }`. That value is a string, so it is quoted, and a negative amount gets the `'` prefix of the `string` formatter.
- **Headers without quotes.** Add `header: (label: string) => label` to `formatters`.

## Pitfalls

- **A custom `string` formatter replaces quoting.** Return the value as is and a `;` or a line break inside a cell splits it. Always wrap in `"` and double inner `"`, as above.
- **The decimal comma needs a `;` delimiter.** With the default `,`, `1230,5` becomes two cells.
- **There is no built-in formula protection.** `@spinajs/templates-csv` does not neutralise `=`, `+`, `-` or `@`; the `string` formatter above is your code. Numbers are not touched, so a negative amount stays a number.
- **The `'` prefix is visible to other programs.** A script that reads the file sees `'=HYPERLINK(...)`. Use the Excel dialect only for files meant for people.
- **Options are app-wide.** Setting `delimiter: ';'` for one report changes every other `.csv` export too; use a second renderer instead (see Variations).

## See also

- [CSV format options](../02-csv-format-options.md)
- [Extending and replacing the CSV renderer](../03-csv-renderer-service.md)
- [Send a query result as a CSV download](01-send-a-query-result-as-a-csv-download.md)
