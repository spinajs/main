import { BasePath, CursorOk, ExportRequest, ExportResponse, Get, Ok, Paged, PagedOk, Query } from '@spinajs/http';
import type { IExportRequest } from '@spinajs/http';
import type { UserDto } from './users.js';

declare const ALL_USERS: AsyncIterable<Readonly<Record<string, unknown>>>;

class UsersFile extends ExportResponse {
  constructor(request: IExportRequest) {
    super(ALL_USERS, [], request, 'users');
  }
}

@BasePath('header-pages')
export class HeaderPagesController {
  @Get()
  @Paged()
  public list(@Query() page?: number, @Query() limit?: number): Promise<PagedOk<UserDto[]>> {
    return Promise.resolve(new PagedOk([], { total: 0, offset: (page ?? 1) - 1, limit: limit ?? 10 }));
  }

  @Get()
  @Paged({ by: 'cursor' })
  public feed(@Query() after?: string): CursorOk<readonly UserDto[]> {
    return new CursorOk([], { next: after ?? null });
  }

  @Get()
  @Paged()
  public byOffset(@Query() offset = 0, @Query() limit = 10): PagedOk<UserDto[]> {
    return new PagedOk([], { total: 0, offset, limit });
  }

  @Get()
  @Paged()
  public async exported(@Query() page?: number, @ExportRequest({ types: ['text/csv'] }) exported?: IExportRequest): Promise<PagedOk<UserDto[]> | ExportResponse> {
    await Promise.resolve();
    return exported ? new ExportResponse(ALL_USERS, [], exported, 'users') : new PagedOk([], { total: 0, offset: page ?? 0, limit: 10 });
  }

  @Get()
  @Paged()
  public twoAnswers(@Query() after?: string): PagedOk<UserDto[]> | CursorOk<UserDto[]> {
    return after === undefined ? new PagedOk([], { total: 0, offset: 0, limit: 10 }) : new CursorOk([], { next: null });
  }

  @Get()
  @Paged()
  public one(): Ok<UserDto> {
    return new Ok({ id: 1, name: 'one' });
  }

  @Get()
  public unmarked(@Query() page?: number): PagedOk<UserDto[]> {
    return new PagedOk([], { total: 0, offset: page ?? 0, limit: 10 });
  }
}

@BasePath('exports')
export class ExportsController {
  @Get()
  @Paged()
  public listOrFile(@ExportRequest() exported?: IExportRequest): PagedOk<UserDto[]> | UsersFile {
    return exported ? new UsersFile(exported) : new PagedOk([], { total: 0, offset: 0, limit: 10 });
  }

  @Get()
  public file(@ExportRequest() exported: IExportRequest): ExportResponse {
    return new UsersFile(exported);
  }

  @Get()
  public maybeFile(@ExportRequest() exported?: IExportRequest): Promise<ExportResponse | undefined> {
    return Promise.resolve(exported && new UsersFile(exported));
  }
}
