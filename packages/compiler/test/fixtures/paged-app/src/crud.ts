import { BaseController, BasePath, Get, NotFound, Ok, Paged, PagedOk, Query } from '@spinajs/http';
import type { Page, PageQuery } from '@spinajs/http';

export interface ArticleDto { id: number; title: string }

export abstract class BaseCrud<T> extends BaseController {
  @Get()
  public list(@Query() query: PageQuery): Promise<Ok<Page<T>>> {
    return this.load(query.page ?? 1).then((items) => new Ok({ items, total: items.length }));
  }

  @Get()
  public maybe(@Query() page?: number): Promise<Ok<Page<T>> | NotFound> {
    return this.load(page ?? 1).then((items) => (items.length ? new Ok({ items, total: items.length }) : new NotFound({})));
  }

  @Get()
  @Paged()
  public rows(@Query() page = 1): Promise<PagedOk<T[]>> {
    return this.load(page).then((rows) => new PagedOk(rows, { total: rows.length, offset: 0, limit: 10 }));
  }

  protected abstract load(page: number): Promise<T[]>;
}

@BasePath('articles')
export class ArticlesController extends BaseCrud<ArticleDto> {
  protected load(): Promise<ArticleDto[]> { return Promise.resolve([]); }
}
