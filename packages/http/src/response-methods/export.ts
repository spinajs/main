import { AsyncLocalStorage } from 'node:async_hooks';
import type * as express from 'express';
import type { ITabularColumn } from '@spinajs/templates';
import { HTTP_STATUS_CODE, IResponseOptions, Response } from '../interfaces.js';
import type { IExportRequest } from '../route-args/ExportRequest.js';
// import from the defining module, not the package barrel ( see file.ts: the barrel re-forms an import cycle )
import { _setCoockies, _setHeaders } from '../responses.js';

type Row = Readonly<Record<string, unknown>>;

async function* startingWith(first: IteratorResult<Row>, rest: AsyncIterator<Row>): AsyncGenerator<Row> {
  for (let row = first; !row.done; row = await rest.next()) yield row.value;
}

async function* mapped(rows: AsyncIterable<Row>, map: (row: Row) => Row): AsyncGenerator<Row> {
  for await (const row of rows) yield map(row);
}

/**
 * 200 with every row as a file to download, written by the `TabularRenderer` that `@ExportRequest()` picked. `filename`
 * has no extension. Build it in the handler: the rows are read in the async context (principal, tenant) it is built in.
 */
export class ExportResponse extends Response<null> {
  protected _errorCode = HTTP_STATUS_CODE.OK;
  protected _template = '';

  // The rows are read after the handler returned, and authorization and tenancy take their scope when a statement runs.
  private readonly inHandlerContext = AsyncLocalStorage.snapshot();

  constructor(
    protected rows: AsyncIterable<Row>,
    protected columns: readonly ITabularColumn[],
    protected exported: IExportRequest,
    protected filename: string,
    options?: IResponseOptions,
  ) {
    super(null, options);
  }

  /**
   * Replaces each row by `map(row)` as it is read, before a column takes its cell from it. For a middleware that limits
   * what the caller reads: `data` of this reply is null.
   */
  public mapRows(map: (row: Row) => Row): void {
    this.rows = mapped(this.rows, map);
  }

  public async execute(_req: express.Request, res: express.Response): Promise<void> {
    await this.inHandlerContext(() => this.send(res));
  }

  private async send(res: express.Response): Promise<void> {
    const rows = this.rows[Symbol.asyncIterator]();
    try {
      // read before anything is set on `res`, so a query that fails or is refused gets an ordinary error reply
      const first = await rows.next();
      this.setHead(res);
      await this.write(startingWith(first, rows), res);
    } finally {
      await rows.return?.();
    }
  }

  private setHead(res: express.Response): void {
    const { renderer } = this.exported;
    res.status(this.statusCode);
    if (this.options?.Coockies?.length) {
      _setCoockies(res, this.options);
    }
    _setHeaders(res, this.options);
    res.attachment(`${this.filename.replace(/[\p{Cc}"\\/]/gu, '_')}${renderer.Extension}`);
    res.type(renderer.MediaType);
  }

  private async write(rows: AsyncIterable<Row>, res: express.Response): Promise<void> {
    try {
      await this.exported.renderer.renderRows(this.columns, rows, res);
    } catch (err) {
      // closed without an error: the client cancelled the download
      if (res.destroyed && !res.errored) return;
      throw err;
    }
  }
}
