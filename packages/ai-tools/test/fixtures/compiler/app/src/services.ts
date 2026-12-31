import { AiTool, fromArg } from '@spinajs/ai-tools';
import { InvoiceQuery, InvoiceView } from './dto.js';

export class InvoiceTools {
  @AiTool({
    name: 'billing.invoice.archive',
    description: 'Archives the closed invoices.',
    access: { permission: 'invoice:update' },
    input: { type: 'object', properties: { before: { type: 'string' } } },
    output: InvoiceView,
  })
  public async archive(): Promise<void> {}

  @AiTool({
    name: 'billing.invoice.export',
    title: 'Export invoices',
    effect: 'read',
    access: { permission: ['invoice:read', 'invoice:export'], resource: fromArg('id', 'invoice'), domain: 'billing' },
    input: InvoiceQuery,
    output: InvoiceView,
    origin: 'trusted',
  })
  public async nightly(): Promise<InvoiceView[]> {
    return [];
  }
}
