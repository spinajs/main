import { BaseController, BasePath, Body, CursorOk, Get, NoContent, Ok, Paged, PagedOk, pageIndexLinks, Post, Query, QueryField } from '@spinajs/http';
import type { CursorPage, CursorQuery, Page, PageQuery } from '@spinajs/http';

export interface UserDto { id: number; name: string }
export interface CreateUserDto { name: string }
export type ListQuery = { search?: string };

export interface ZeroBasedQuery {
  /** @minimum 0 */
  page: number;
  perPage?: number;
}

export interface TagDto { name: string }

/** The server clamps every page to this size, whatever the client asks for. */
export const MAX_PAGE_SIZE = 2;

export const users: UserDto[] = [];

export function resetUsers(count: number): void {
  users.splice(0, users.length, ...Array.from({ length: count }, (_, i) => ({ id: i + 1, name: `user ${i + 1}` })));
}

function slice<T>(items: T[], index: number, size: number | undefined): Page<T> {
  const clamped = Math.min(size ?? MAX_PAGE_SIZE, MAX_PAGE_SIZE);
  return { items: items.slice(index * clamped, (index + 1) * clamped), total: items.length };
}

function afterCursor<T>(items: T[], cursor: string | undefined, size: number | undefined, id: (item: T) => string): CursorPage<T> {
  const start = cursor === undefined ? 0 : items.findIndex((item) => id(item) === cursor) + 1;
  const page = items.slice(start, start + Math.min(size ?? MAX_PAGE_SIZE, MAX_PAGE_SIZE));
  return { items: page, next: start + page.length < items.length ? id(page[page.length - 1]) : null };
}

@BasePath('users')
export class UsersController extends BaseController {
  @Get()
  public async list(@Query() query: ListQuery & PageQuery): Promise<Ok<Page<UserDto>>> {
    return new Ok(slice(users, (query.page ?? 1) - 1, query.pageSize));
  }

  @Get()
  public async zero(@QueryField() query: ZeroBasedQuery): Promise<Ok<Page<UserDto>>> {
    // A whole query reaches the handler as the query string's own text.
    return new Ok(slice(users, Number(query.page), query.perPage === undefined ? undefined : Number(query.perPage)));
  }

  @Get()
  public async feed(@Query() cursor?: string, @Query() pageSize?: number): Promise<Ok<CursorPage<UserDto>>> {
    return new Ok(afterCursor(users, cursor, pageSize, (u) => String(u.id)));
  }

  /**
   * Past the first page it sends an empty reply, although `total` says there is more: what a route typed as an optional
   * page sends. The handler still has to return a response, hence the cast.
   */
  @Get()
  public async sparse(@Query() page?: number): Promise<Ok<Page<UserDto>>> {
    return (page ?? 1) === 1 ? new Ok(slice(users, 0, undefined)) : (new NoContent<void>(null) as unknown as Ok<Page<UserDto>>);
  }

  /** A page with no page parameter: no infinite hook. */
  @Get()
  public async everyone(): Promise<Ok<Page<UserDto>>> {
    return new Ok({ items: users, total: users.length });
  }

  @Post()
  public async create(@Body() body: CreateUserDto): Promise<Ok<UserDto>> {
    const user = { id: users.length + 1, name: body.name };
    users.unshift(user);
    return new Ok(user);
  }
}

/** The lists of `UsersController` with the rows as the body and the paging data in headers. */
@BasePath('members')
export class MembersController extends BaseController {
  @Get()
  @Paged()
  public async list(@Query() page?: number, @Query() pageSize?: number): Promise<PagedOk<UserDto[]>> {
    const limit = Math.min(pageSize ?? MAX_PAGE_SIZE, MAX_PAGE_SIZE);
    const offset = ((page ?? 1) - 1) * limit;
    return new PagedOk(users.slice(offset, offset + limit), { total: users.length, offset, limit, links: pageIndexLinks() });
  }

  @Get()
  @Paged()
  public async zero(@QueryField() query: ZeroBasedQuery): Promise<PagedOk<UserDto[]>> {
    const offset = Number(query.page) * MAX_PAGE_SIZE;
    return new PagedOk(users.slice(offset, offset + MAX_PAGE_SIZE), { total: users.length, offset, limit: MAX_PAGE_SIZE });
  }

  @Get()
  @Paged({ by: 'cursor' })
  public async feed(@Query() cursor?: string): Promise<CursorOk<UserDto[]>> {
    const { items, next } = afterCursor(users, cursor, undefined, (u) => String(u.id));
    return new CursorOk(items, { next, param: 'cursor' });
  }

  /** Pages by offset, so it gets no infinite hook, and its rows are no DTO. */
  @Get()
  @Paged()
  public async names(@Query() offset?: number): Promise<PagedOk<string[]>> {
    const from = offset ?? 0;
    return new PagedOk(users.slice(from, from + MAX_PAGE_SIZE).map((u) => u.name), { total: users.length, offset: from, limit: MAX_PAGE_SIZE });
  }
}

const TAGS: TagDto[] = ['a', 'b', 'c'].map((name) => ({ name }));

@BasePath('tags')
export class TagsController extends BaseController {
  @Get()
  public async list(@Query() query: CursorQuery): Promise<Ok<CursorPage<TagDto>>> {
    return new Ok(afterCursor(TAGS, query.cursor, query.pageSize, (t) => t.name));
  }
}
