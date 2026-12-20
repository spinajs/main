import type { IRouteParameter } from '@spinajs/http';

export type OpenApiParamDescription =
  | {
      in: 'header' | 'query' | 'path' | 'cookie';
      name?: string;
      required?: boolean;
      description?: string;
      schema: object;
      /** The media type of a value sent as one encoded text, e.g. JSON in a query string; documents it under `content`. */
      contentType?: string;
    }
  | { in: 'body'; contentType: string; required?: boolean; description?: string; schema: object };

const PARAM_TYPES = new Map<string, (param: IRouteParameter) => OpenApiParamDescription | OpenApiParamDescription[]>();

/**
 * Documents a custom route-arg type, keyed by its `IRouteParameter.Type`. Consulted only for
 * types the builder has no mapping of its own for; a later registration of a type replaces the earlier one.
 */
export function registerOpenApiParamType(type: string, describe: (param: IRouteParameter) => OpenApiParamDescription | OpenApiParamDescription[]): void {
  PARAM_TYPES.set(type, describe);
}

/** undefined when the type is not registered; [] when it is registered and documents nothing. */
export function describeRegisteredParam(param: IRouteParameter): OpenApiParamDescription[] | undefined {
  const describe = PARAM_TYPES.get(param.Type);
  if (!describe) {
    return undefined;
  }

  const described = describe(param);
  return Array.isArray(described) ? described : [described];
}

// @spinajs/http's raw-body args. Registered here because http must not depend on http-swagger.
registerOpenApiParamType('RequestStreamArg', () => ({
  in: 'body',
  contentType: 'application/octet-stream',
  required: true,
  schema: { type: 'string', format: 'binary' },
}));

registerOpenApiParamType('ContentDigestArg', (param) => ({
  in: 'header',
  // The arg reads this header itself, so the argument's own name is never the wire name.
  name: 'content-digest',
  required: (param.Options as { required?: boolean } | null | undefined)?.required === true,
  description: 'RFC 9530 digest of the request body, e.g. `sha-256=:<base64>:`',
  schema: { type: 'string' },
}));

// @spinajs/orm-http's @KeysetQuery(). Registered here because orm-http must not depend on http-swagger.
registerOpenApiParamType('KeysetQueryRouteArg', () => [
  { in: 'query', name: 'limit', required: false, description: 'Rows per page; default 50, clamped to 500', schema: { type: 'integer', minimum: 1 } },
  { in: 'query', name: 'after', required: false, description: 'The `next` cursor of the page before', schema: { type: 'string' } },
  { in: 'query', name: 'before', required: false, description: 'The `previous` cursor of the page after', schema: { type: 'string' } },
]);

type ListDescriptor = {
  GroupableColumns?: Set<string>;
  AggregatableColumns?: Map<string, string[]>;
  IncludableRelations?: Set<string>;
};

// orm-http's list args. Registered here because http-swagger reads orm descriptors by symbol and depends on neither orm nor orm-http.
function listDescriptorOf(param: IRouteParameter): ListDescriptor {
  if (typeof param.Options !== 'function') {
    return {};
  }
  const descriptor: ListDescriptor | undefined = Reflect.getMetadata(Symbol.for('MODEL_DESCRIPTOR'), param.Options);
  return descriptor ?? {};
}

/** orm-http's `IAggregateColumns`, the other form `@Aggregate()` takes. */
type AggregateColumns = { groupable: string[]; aggregatable: Record<string, string[]> };

function isAggregateColumns(options: unknown): options is AggregateColumns {
  return typeof options === 'object' && options !== null && 'groupable' in options && Array.isArray(options.groupable) && 'aggregatable' in options && typeof options.aggregatable === 'object' && options.aggregatable !== null;
}

function aggregateColumnsOf(param: IRouteParameter): { groupable: string[]; aggregatable: [string, string[]][] } {
  if (isAggregateColumns(param.Options)) {
    return { groupable: param.Options.groupable, aggregatable: Object.entries(param.Options.aggregatable) };
  }
  const descriptor = listDescriptorOf(param);
  return { groupable: [...(descriptor.GroupableColumns ?? [])], aggregatable: [...(descriptor.AggregatableColumns ?? [])] };
}

// orm-http's aggregateSchemaFor() and limits (aggregate.ts), which the server validates with.
const MEASURE_NAME = '^[A-Za-z_][A-Za-z0-9_]{0,62}$';
const MAX_MEASURES = 16;
const MAX_GROUP_COLUMNS = 8;

registerOpenApiParamType('AggregateModelRouteArg', (param) => {
  const { groupable, aggregatable } = aggregateColumnsOf(param);
  const countable = [...new Set([...groupable, ...aggregatable.map(([column]) => column)])];

  const measured = aggregatable.map(([column, functions]) => ({
    type: 'object',
    additionalProperties: false,
    required: ['name', 'fn', 'column'],
    properties: { name: { type: 'string', pattern: MEASURE_NAME }, fn: { type: 'string', enum: functions }, column: { type: 'string', enum: [column] } },
  }));
  const counted = {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'fn'],
    properties: {
      name: { type: 'string', pattern: MEASURE_NAME },
      fn: { type: 'string', enum: ['count'] },
      ...(countable.length > 0 ? { column: { type: 'string', enum: countable } } : {}),
    },
  };

  return {
    in: 'query',
    required: false,
    // The argument parses one JSON string, not the exploded form-style object `schema` alone would describe.
    contentType: 'application/json',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['measures'],
      properties: {
        groupBy: { type: 'array', maxItems: MAX_GROUP_COLUMNS, uniqueItems: true, items: groupable.length > 0 ? { type: 'string', enum: groupable } : { not: {} } },
        measures: { type: 'array', minItems: 1, maxItems: MAX_MEASURES, items: { anyOf: [...measured, counted] } },
        order: {
          type: 'array',
          maxItems: MAX_GROUP_COLUMNS + MAX_MEASURES,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['column'],
            properties: { column: { type: 'string', maxLength: 128 }, order: { type: 'string', enum: ['ASC', 'DESC', 'asc', 'desc'] } },
          },
        },
        limit: { type: 'integer', minimum: 1 },
      },
    },
  };
});

registerOpenApiParamType('IncludeModelRouteArg', (param) => {
  const includable = [...(listDescriptorOf(param).IncludableRelations ?? [])];

  return {
    in: 'query',
    required: false,
    description: includable.length > 0 ? `Relations to load, comma separated: ${includable.join(', ')}` : 'No relation can be included',
    // Comma separated text on the wire; the enum documents the names one entry may take.
    schema: { type: 'array', items: includable.length > 0 ? { type: 'string', enum: includable } : { type: 'string' } },
  };
});
