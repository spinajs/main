import { BaseController, BasePath, Get, Ok, Post, Query } from '@spinajs/http';
import { RelationName } from '@spinajs/orm';
import { Aggregate, Filter, Include } from '../../src/decorators.js';
import { FromModel } from '../../src/index.js';
import { IAggregateRequest, IFilterRequest } from '../../src/interfaces.js';
import { SEARCH_QUERY, SortingDTO } from '../../src/dto.js';
import { readList } from '../../src/list.js';
import { readAggregateRows } from '../../src/aggregate.js';
import { Customer, Order } from '../list-fixture.js';

@BasePath('lq')
export class ListQueries extends BaseController {
  @Get('aggregate')
  public async aggregate(@Aggregate(Order) aggregate: IAggregateRequest) {
    if (!aggregate) {
      return new Ok({ aggregates: null });
    }
    const rows = await Order.query().aggregate(aggregate).asRaw<Record<string, unknown>[]>();
    return new Ok({ aggregates: readAggregateRows(rows, aggregate) });
  }

  @Get('customers/aggregate')
  public async customerAggregate(@Aggregate(Customer) aggregate: IAggregateRequest) {
    const rows = await Customer.query().aggregate(aggregate).asRaw<Record<string, unknown>[]>();
    return new Ok({ aggregates: readAggregateRows(rows, aggregate) });
  }

  @Get('sorted')
  public sorted(@Query() sorting: SortingDTO) {
    return new Ok({ by: sorting.by });
  }

  @Get('orders')
  public async orders(@Include(Order) include: RelationName<Order>[]) {
    const query = Order.query().order('Id');
    if (include.length > 0) {
      query.populate(include);
    }
    const rows = await query;
    return new Ok(rows.map((row) => row.dehydrateWithRelations()));
  }

  @Get('search')
  public async search(@Query(SEARCH_QUERY) search?: string) {
    return new Ok((await readList(Order, { search })).rows);
  }

  @Get('filtered')
  public async filtered(@Filter(Order) filter: IFilterRequest) {
    return new Ok((await readList(Order, { filter })).rows);
  }

  @Post('orders')
  public async ordersFromBody(@Include(Order) include: RelationName<Order>[]) {
    return this.orders(include);
  }

  // `_include` hands @FromModel the request's `include`, as in Simple.testInclude.
  @Get('orders/:order')
  public one(@FromModel() order: Order, @Query() _include: string) {
    return new Ok(order.dehydrateWithRelations());
  }
}
