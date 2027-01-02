import { BaseController, BasePath, ExportRequest, Get, IExportRequest, Ok, Paged, Query } from '@spinajs/http';

/**
 * List routes that page through headers or export a table.
 * @tags PagedTests
 */
@BasePath('paged')
export class PagedListController extends BaseController {
  /**
   * List orders
   * @returns {object[]} The rows of the page
   */
  @Get('orders')
  @Paged()
  public orders(@Query({ type: 'string', maxLength: 200 }) search?: string, @ExportRequest() exported?: IExportRequest) {
    return new Ok([{ search, exported: !!exported }]);
  }

  /** Feed */
  @Get('feed')
  @Paged({ by: 'cursor' })
  public feed() {
    return new Ok([]);
  }

  /** Export in the types the route names, reading nothing else from the request */
  @Get('totals')
  public totals(@ExportRequest({ types: ['text/csv', 'application/pdf'] }) exported?: IExportRequest) {
    return new Ok([{ exported: !!exported }]);
  }

  /**
   * Export with an example of the file
   * @produces text/csv
   * @produces application/json
   * @example Id,Name
   */
  @Get('described')
  public described(@ExportRequest() exported?: IExportRequest) {
    return new Ok([{ exported: !!exported }]);
  }
}
