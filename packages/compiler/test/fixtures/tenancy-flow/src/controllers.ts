import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Autoinject } from '@spinajs/di';
import { InvoiceService } from './services.js';

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Autoinject(InvoiceService)
  protected Invoices: InvoiceService;

  @Get('open')
  public async open() {
    return new Ok(await this.Invoices.open());
  }

  @Get('countries')
  public async countries() {
    return new Ok(await this.Invoices.countries());
  }

  @Get('scoped')
  public async scoped() {
    return new Ok(await this.Invoices.inTenant());
  }

  @Get('everywhere')
  public async everywhere() {
    return new Ok(await this.Invoices.everywhere());
  }

  @Get('rollup')
  public async rollup() {
    await this.Invoices.rollup();
    return new Ok();
  }

  @Get('each')
  public async each() {
    await this.Invoices.each();
    return new Ok();
  }
}
