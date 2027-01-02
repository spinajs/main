import { AsyncLocalStorage } from 'node:async_hooks';
import { BaseController, BasePath, ExportRequest, ExportResponse, Get, IExportRequest, IReplyContext, Middleware, offsetLinks, Paged, Query, RouteMiddleware } from '@spinajs/http';
import { Filter } from '../../src/decorators.js';
import { IFilterRequest } from '../../src/interfaces.js';
import { PaginationDTO, SEARCH_QUERY, SortingDTO } from '../../src/dto.js';
import { listReply } from '../../src/reply.js';
import { Order, Shipment } from '../list-fixture.js';

/** Stands for the tenant or the principal a handler runs as. */
export const tenant = new AsyncLocalStorage<string>();

/** Limits an export as the field filter of `@spinajs/authz-http` does; that package is no dependency of this one. */
export class HideAllButIdAndCode extends RouteMiddleware {
  public onAfter({ response }: IReplyContext): void {
    if (response instanceof ExportResponse) response.mapRows(({ Id, Code }) => ({ Id, Code }));
  }
}

@BasePath('replies')
export class ListReplies extends BaseController {
  @Get('orders')
  @Paged()
  public orders(
    @Query() pagination?: PaginationDTO,
    @Query() sorting?: SortingDTO,
    @Query(SEARCH_QUERY) search?: string,
    @Filter(Order) filter?: IFilterRequest,
    @ExportRequest({ maxRows: 4 }) exported?: IExportRequest,
  ) {
    return listReply(Order, { pagination, sorting, search, filter, export: exported }, { filename: 'orders' });
  }

  @Get('links')
  public links(@Query() own: boolean) {
    return listReply(Order, { pagination: { limit: 2 } }, { links: own ? offsetLinks() : null });
  }

  @Get('limited')
  @Middleware(HideAllButIdAndCode)
  public limited(@ExportRequest({ maxRows: 1000 }) exported?: IExportRequest) {
    return listReply(Shipment, { export: exported });
  }

  @Get('shipments')
  public shipments(@Query() name: string, @ExportRequest({ maxRows: 1000 }) exported?: IExportRequest) {
    return tenant.run(name, () => listReply(Shipment, { export: exported }));
  }
}
