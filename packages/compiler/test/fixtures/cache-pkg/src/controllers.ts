import '@spinajs/authz-orm';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { ResponseCache } from '../vendor/cache-http/index.js';
import { Invoice } from './models.js';

@BasePath('reports')
export class ReportsController extends BaseController {
  @Get('mine')
  @ResponseCache({ ttl: '1m', scope: 'shared', sharedBecause: 'one report for all' })
  public async mine() {
    return new Ok(await Invoice.query().accessible('invoice:read'));
  }

  @Get('all')
  @ResponseCache({ ttl: '1m', scope: 'shared', sharedBecause: 'one report for all' })
  public async all() {
    return new Ok(await Invoice.where({ customer_id: 1 }));
  }

  @Get('own')
  @ResponseCache({ ttl: '1m' })
  public async own() {
    return new Ok(await Invoice.query().accessible('invoice:read'));
  }

  @Get('team')
  @ResponseCache({ ttl: '1m', scope: 'tenant', sharedBecause: 'one report per tenant' })
  public async team() {
    return new Ok(await Invoice.query().accessible('invoice:read'));
  }

  @Get('write')
  @ResponseCache({ ttl: '1m', scope: 'shared', sharedBecause: 'one report for all' })
  public async write() {
    await Invoice.update({ customer_id: 2 }).accessible('invoice:update');
    return new Ok(await Invoice.query().unscoped('one report for all'));
  }

  @Get('served')
  @ResponseCache({ ttl: '1m' })
  public async served() {
    return new Ok(await scopedInvoices());
  }
}

async function scopedInvoices() {
  return Invoice.query().accessible('invoice:read');
}

@BasePath('dup')
export class DupBase extends BaseController {
  @Get('list')
  @ResponseCache({ ttl: '1m', scope: 'shared', sharedBecause: 'one report for all' })
  public async list() {
    return new Ok(await Invoice.query().accessible('invoice:read'));
  }
}

@BasePath('dup')
export class DupSub extends DupBase {}
