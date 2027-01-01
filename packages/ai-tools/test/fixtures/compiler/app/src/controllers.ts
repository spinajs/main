import { BaseController, BasePath, Get, Ok, Post, Put } from '@spinajs/http';
import { AiTool } from '@spinajs/ai-tools';
import { InvoiceView } from './dto.js';

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @AiTool({ name: 'billing.invoice.list', description: 'Lists the open invoices.' })
  @Get('open')
  public async open() {
    return new Ok([]);
  }

  @AiTool({ name: 'billing.invoice.close', description: 'Closes an invoice.', output: InvoiceView })
  @Put('close')
  public async close() {
    return new Ok();
  }

  @Get('plain')
  public async plain() {
    return new Ok();
  }
}

export abstract class ArchiveController extends BaseController {
  @Get('archived')
  public async archived() {
    return new Ok([]);
  }
}

@BasePath('reports')
export class ReportsController extends ArchiveController {
  @AiTool({ name: 'billing.report.search', effect: 'read' })
  @Post('search')
  public async search() {
    return new Ok([]);
  }
}
