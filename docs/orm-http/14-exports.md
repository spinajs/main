# Exports

A user filters a list and wants what they see as a file. `listReply` sends it from the same route: with an `@ExportRequest()` argument, a client that asks for `text/csv` gets every row that the filter and the search match, in the order of the list.

```ts sample
import { BaseController, BasePath, ExportRequest, Get, IExportRequest, Paged, Query } from '@spinajs/http';
import { Connection, Model, ModelBase, Primary, Sortable } from '@spinajs/orm';
import { Filter, Filterable, IFilterRequest, listReply, PaginationDTO, SEARCH_QUERY, Searchable, SortingDTO } from '@spinajs/orm-http';
import '@spinajs/templates-csv';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  @Sortable()
  @Filterable(['eq', 'in'])
  public Status: string;

  @Searchable()
  public Note: string;
}

@BasePath('orders')
export class OrderController extends BaseController {
  @Get('/')
  @Paged()
  public list(
    @Query() pagination?: PaginationDTO,
    @Query() sorting?: SortingDTO,
    @Query(SEARCH_QUERY) search?: string,
    @Filter(Order) filter?: IFilterRequest,
    @ExportRequest({ maxRows: 5000 }) exported?: IExportRequest,
  ) {
    return listReply(Order, { pagination, sorting, search, filter, export: exported }, { filename: 'orders' });
  }
}
```

```http
GET /orders?search=urgent
Accept: text/csv, application/json;q=0.5

HTTP/1.1 200 OK
Content-Type: text/csv; charset=utf-8
Content-Disposition: attachment; filename="orders.csv"

"Id","Status","Note"
1,"open","urgent delivery"
5,"paid","urgent"
```

The file types are those of the [`TabularRenderer`](../templates/10-tabular-renderers.md)s in the app; the import of `@spinajs/templates-csv` registers the one for `text/csv`. [Exports through `Accept`](../http/10-responses.md#exports-through-accept) has the options of `@ExportRequest()` and the rules of the negotiation.

## How it works

1. `@ExportRequest()` reads `Accept`. For a file type, `exported` holds the renderer and the row cap; otherwise it is `undefined` and `listReply` answers the page.
2. `streamList` builds the statements with the same filter, search, sort, `scope` and `columns` as `readList`, and counts the matching rows. `pagination` is ignored.
3. More rows than the cap are refused before a byte is sent; see below.
4. `exportColumnsOf` picks the columns, and `ExportResponse` writes the file. It reads the rows in batches of 500 while it sends them.

## More rows than the cap

The cap is `maxRows` of `@ExportRequest()`, or `http.export.maxRows`. The refusal is JSON also for a client that accepts only `text/csv`:

```json
{ "type": "about:blank", "title": "Coded Http Exception", "status": 400, "detail": "The export matches 7200 rows, more than the 5000 allowed; narrow the filter or the search", "instance": "/orders", "code": "export.too-many-rows", "details": { "total": 7200, "maxRows": 5000 } }
```

Other refusals, such as a wrong filter, follow `Accept`: a client that accepts only `text/csv` gets 406 in place of the 400. Send `Accept: text/csv, application/json;q=0.5`, as in [the download with `fetch()`](../http/10-responses.md#exports-through-accept).

## Columns

- The file has the columns of the table, or the primary key and those of `options.columns`. The header is the property name.
- A `@Hidden()` column is never in the file, also when `options.columns` names it. As in a list, a request can sort by a hidden column that is `@Sortable()`, and the order of the rows then tells something about it.
- The columns of a date come as luxon `DateTime`, so a renderer can write a date cell. In CSV they are the same ISO 8601 text as in the JSON list.
- A request can filter, search and sort an export by [columns that another package adds](07-custom-filter-columns.md#columns-added-by-other-packages). Their values are not in the file, and `expandRows` is not called.
- `include` is refused with `InvalidArgument`: a file is one table.

For other columns or headers, build the reply yourself. The handler then sends the page with `listReply` and the file with this:

```ts sample
import { ExportResponse, IExportRequest } from '@spinajs/http';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { IListRequest, streamList } from '@spinajs/orm-http';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public Net: number;

  public Tax: number;
}

export async function orderReport(request: IListRequest, exported: IExportRequest) {
  const rows = await streamList(Order, request, { maxRows: exported.maxRows });
  const columns = [{ key: 'Id', label: 'Order' }, { key: 'Gross', value: (row: Readonly<Record<string, unknown>>) => Number(row.Net) + Number(row.Tax) }];
  return new ExportResponse(rows, columns, exported, 'orders');
}
```

`exportColumnsOf(Model, { columns })` gives the default columns, to add to or to relabel.

## Important behaviour

- **Access and tenant.** The count and every batch run as the principal and the tenant that the handler had when it called `listReply`, also inside `runAs()` or `runInTenant()`. A `scope` with `.accessible()` is planned again for each statement.
- **Fields the caller may not read.** With `@Access(..., { fields: 'filter' })` of `@spinajs/authz-http` the file shows the values that the JSON list shows: a column the caller may not read keeps its heading, and its cells are empty ([Field filters](../authz-http/06-field-filters.md)). Without it, every caller gets every column that is not `@Hidden()`.
- **Rows that change during an export.** Each batch is a statement of its own. A row written or deleted in between can shift the others, so a row can be missing or appear twice. The file never holds more rows than were counted.
- **Ties.** A batch continues where the last one ended, so the order must be unique. The primary key at the end of the sort sees to it, also after a `fallbackSort` of yours. A model without a primary key needs a `fallbackSort` on a unique column.
- **Late failures.** After the first bytes an error cuts the connection, and the client sees a failed download.

## Related

- [Lists and includes](12-lists-and-includes.md): the page that the same route answers.
- [Tabular export](../templates-csv/04-tabular-export.md): the CSV format and its formula escaping.
