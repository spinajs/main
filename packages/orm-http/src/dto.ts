import { SortOrder } from '@spinajs/orm';
import { Schema } from '@spinajs/validation';
import { DEFAULT_PAGE } from './paging.js';
import { IAggregateMeasure, IAggregateRequest } from './interfaces.js';

@Schema({
  type: 'object',
  $id: 'arrow.common.PaginationDTO',
  // Must match the class fields below — otherwise `page` is never validated
  // and offset/take validate phantom properties that the class never declares.
  properties: {
    limit: { type: 'number', minimum: 0 },
    page: { type: 'number', minimum: 0 },
  },
})
export class PaginationDTO {
  // Optional: neither field is `required` in the schema above, so a client may
  // send `{ page: 2 }` (or nothing at all) and the field stays undefined.
  // The compiler reads `@minimum`, not `@Schema`: pages start at 0 for a generated client.
  /** @minimum 0 */
  public limit?: number;
  /** @minimum 0 */
  public page?: number;

  constructor(data: Partial<PaginationDTO>) {
    Object.assign(this, data);
  }
}

@Schema({
  type: 'object',
  $id: 'arrow.common.OrderDTO',
  properties: {
    order: { type: 'string', enum: ['ASC', 'DESC', 'asc', 'desc'] },
    column: { type: 'string' },
  },
})
export class OrderDTO {
  // Optional for the same reason as PaginationDTO — the schema requires neither.
  public order?: SortOrder;
  public column?: string;

  constructor(data: Partial<OrderDTO>) {
    Object.assign(this, data);
  }
}

@Schema({
  type: 'object',
  $id: 'arrow.common.KeysetPaginationDTO',
  properties: {
    limit: { type: 'number', minimum: 1 },
    after: { type: 'string' },
    before: { type: 'string' },
  },
})
export class KeysetPaginationDTO {
  public limit: number = DEFAULT_PAGE.limit;
  public after?: string;
  public before?: string;

  constructor(data: Partial<KeysetPaginationDTO>) {
    Object.assign(this, data);
  }
}

export const MAX_SEARCH_LENGTH = 200;

/** Schema of a list's search text: `@Query(SEARCH_QUERY) search?: string`. */
export const SEARCH_QUERY = { type: 'string', maxLength: MAX_SEARCH_LENGTH };

/** `?sorting={"by":[{"column":"dueDate","order":"DESC"}]}`: earlier entries win. An object, so the query parameter is one JSON value. */
@Schema({
  type: 'object',
  $id: 'spinajs.orm-http.SortingDTO',
  additionalProperties: false,
  properties: {
    by: {
      type: 'array',
      maxItems: 16,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['column'],
        properties: {
          column: { type: 'string', maxLength: 128 },
          order: { type: 'string', enum: ['ASC', 'DESC', 'asc', 'desc'] },
        },
      },
    },
  },
})
export class SortingDTO {
  public by: OrderDTO[];

  // The framework builds a DTO also for an absent parameter, so `data` may be undefined. A `by` that is no list is
  // kept as sent: the class `@Schema` is checked after the DTO is built and answers 400 for it.
  constructor(data?: Partial<SortingDTO>) {
    this.by = Array.isArray(data?.by) ? data.by.map((entry) => new OrderDTO(entry)) : (data?.by ?? []);
  }
}

/** `?aggregate={"groupBy":["status"],"measures":[{"name":"total","fn":"sum","column":"amount"}]}`. No `@Schema`: the schema depends on the model, the route argument supplies it. */
export class AggregateDTO implements IAggregateRequest {
  public groupBy?: string[];
  public measures: IAggregateMeasure[];
  public order?: { column?: string; order?: SortOrder }[];
  public limit?: number;

  constructor(data: Partial<AggregateDTO>) {
    Object.assign(this, data);
  }
}

/** One page of a list: declare a subclass per model with `@Schema(listResponseSchema(...))` and name it in `@returns`. */
export class ListResponseDTO<T> {
  public rows: T[];
  /** Rows matching the filter, before paging. */
  public total: number;
  public aggregates?: Record<string, unknown>[];

  constructor(data: Partial<ListResponseDTO<T>>) {
    Object.assign(this, data);
  }
}

/** JSON schema of a list answer whose rows match `row` (a schema object or `{ $ref }`). */
export function listResponseSchema(id: string, row: object, options: { aggregates?: boolean } = {}) {
  return {
    $id: id,
    type: 'object',
    required: ['rows', 'total'],
    properties: {
      rows: { type: 'array', items: row },
      total: { type: 'integer', minimum: 0 },
      ...(options.aggregates !== false && {
        aggregates: { type: 'array', items: { type: 'object', additionalProperties: true } },
      }),
    },
  };
}
