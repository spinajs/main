import type { PrincipalRef } from '@spinajs/principal';
import { Schema, type StandardSchemaV1 } from '@spinajs/validation';
import { ArgHydrator, BaseController, BasePath, Body, BodyField, Get, Hydrator, Ok, Post, Query, QueryField, Req, type Request } from '../../../src/index.js';

export class CreateItem {
  public name: string;
  public count: number;
  public tags?: string[];

  constructor(data: Partial<CreateItem>) {
    Object.assign(this, data);
  }
}

const LOOSE_ITEM_SCHEMA = { $id: 'manifest-validation.loose-item', type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };

@Schema(LOOSE_ITEM_SCHEMA)
export class LooseItem {
  public name: string;
  public count: number;

  constructor(data: Partial<LooseItem>) {
    Object.assign(this, data);
  }
}

const nameOnly: StandardSchemaV1 = {
  '~standard': {
    version: 1,
    vendor: 'hand',
    validate: (value) => (typeof (value as { name?: unknown })?.name === 'string' ? { value } : { issues: [{ message: 'name must be a string', path: ['name'] }] }),
  },
};

@Schema(nameOnly)
export class StandardItem {
  public name: string;
  public count: number;

  constructor(data: Partial<StandardItem>) {
    Object.assign(this, data);
  }
}

export class StandardEnvelope {
  public item: StandardItem;

  constructor(data: Partial<StandardEnvelope>) {
    Object.assign(this, data);
  }
}

const base = () => ({ type: 'object' });

@Schema({ ...base(), $id: 'manifest-validation.partial-item', properties: { name: { type: 'string' } } })
export class PartialItem {
  public name: string;

  constructor(data: Partial<PartialItem>) {
    Object.assign(this, data);
  }
}

export class Envelope {
  public item: PartialItem;
  public note?: string;

  constructor(data: Partial<Envelope>) {
    Object.assign(this, data);
  }
}

export class RouteSchemaItem {
  public name: string;
  public count: number;

  constructor(data: Partial<RouteSchemaItem>) {
    Object.assign(this, data);
  }
}

export class NameHydrator extends ArgHydrator {
  public hydrate(input: unknown): Promise<HydratedItem> {
    return Promise.resolve(new HydratedItem(input as Partial<HydratedItem>));
  }
}

@Hydrator(NameHydrator)
export class HydratedItem {
  public name: string;

  constructor(data: Partial<HydratedItem>) {
    Object.assign(this, data);
  }
}

/** Assigns every key it is given, as ORM `ModelBase.hydrate()` does. */
export class HydratedRecord {
  [key: string]: unknown;

  public hydrate(data: object): void {
    Object.assign(this, data);
  }
}

export type Named = { name: string };
export type Counted = { count: number };

export interface SearchQuery {
  page: number;
  term?: string;
  exact?: boolean;
}

@BasePath('manifest-validation')
export class ManifestValidationController extends BaseController {
  @Post()
  public create(@Body() item: CreateItem) {
    return new Ok({ name: item.name, count: item.count });
  }

  @Post()
  public loose(@Body() item: LooseItem) {
    return new Ok({ name: item.name });
  }

  @Post()
  public standard(@Body() item: StandardItem) {
    return new Ok({ name: item.name });
  }

  @Post()
  public standardEnvelope(@Body() envelope: StandardEnvelope) {
    return new Ok({ name: envelope.item.name });
  }

  @Post()
  public envelope(@Body() envelope: Envelope) {
    return new Ok({ name: envelope.item.name });
  }

  @Post()
  public assign(@Body() item: CreateItem, @Req() req: Request) {
    const record = new HydratedRecord();
    record.hydrate(item);
    return new Ok({ dto: Object.keys(item), model: Object.keys(record), reauthPassword: (req.body as Record<string, unknown>).reauthPassword ?? null });
  }

  @Post()
  public assignFields(@BodyField() item: CreateItem, @Req() req: Request) {
    return new Ok({ dto: Object.keys(item), reauthPassword: (req.body as Record<string, unknown>).reauthPassword ?? null });
  }

  @Post('routeSchema', { item: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } })
  public routeSchema(@Body() item: RouteSchemaItem) {
    return new Ok({ name: item.name });
  }

  @Post()
  public hydrated(@Body() item: HydratedItem) {
    return new Ok({ name: item.name });
  }

  @Post()
  public both(@Body() body: Named & Counted) {
    return new Ok({ name: body.name, count: body.count });
  }

  @Post()
  public pair(@Body() first: Named, @Body() second: Counted) {
    return new Ok({ name: first.name, count: second.count });
  }

  @Post()
  public principal(@Body() ref: PrincipalRef) {
    return new Ok({ type: ref.type });
  }

  @Get()
  public search(@QueryField() query: SearchQuery) {
    return new Ok({ page: query.page, pageType: typeof query.page, exact: query.exact ?? null });
  }

  @Get()
  public sorted(@Query() sort: 'asc' | 'desc', @Query() limit?: number) {
    return new Ok({ sort, limit: limit ?? null });
  }
}
