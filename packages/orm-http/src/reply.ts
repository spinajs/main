import { ExportResponse, jsonPageLinks, PagedOk } from '@spinajs/http';
import type { IExportRequest, IPageLinks } from '@spinajs/http';
import type { ModelBase } from '@spinajs/orm';
import { exportColumnsOf, readList, streamList } from './list.js';
import type { IListOptions, IListRequest } from './list.js';

export interface IListReplyRequest extends IListRequest {
  /** From `@ExportRequest()`: set when the client asked for a file. */
  export?: IExportRequest;
}

export interface IListReplyOptions extends IListOptions {
  /** Query parameters of the `Link` header. Default `jsonPageLinks()`, what `@Query() pagination: PaginationDTO` reads; `null` sends no `Link`. */
  links?: IPageLinks | null;
  /** Name of the exported file, without extension. Default: the name of the model. */
  filename?: string;
}

/** The reply of a list route: one page of `model`, or every matching row as the file the request asks for. */
export async function listReply<M extends typeof ModelBase>(model: M, request: IListReplyRequest, options: IListReplyOptions = {}): Promise<PagedOk<Record<string, unknown>[]> | ExportResponse> {
  const { export: exported } = request;
  if (exported) {
    const rows = await streamList(model, request, { ...options, maxRows: exported.maxRows });
    return new ExportResponse(rows, exportColumnsOf(model, options), exported, options.filename ?? model.getModelDescriptor().Name);
  }

  const { rows, total, offset, limit } = await readList(model, request, options);
  const links = options.links === undefined ? jsonPageLinks() : (options.links ?? undefined);
  return new PagedOk(rows, { total, offset, limit, links });
}
