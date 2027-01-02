import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Filter, readList } from '@spinajs/orm-http';
import type { IFilterRequest } from '@spinajs/orm-http';
import { Customer } from '../fixture.js';

@BasePath('customers')
export class Customers extends BaseController {
  @Get('/')
  public async list(@Filter(Customer) filter: IFilterRequest) {
    return new Ok(await readList(Customer, { filter }));
  }
}
