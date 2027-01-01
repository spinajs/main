import { aiToolForRoute } from '@spinajs/ai-tools';
import { PaymentsAdmin, PaymentsController } from '@acme/billing';
import { InvoicesController, ReportsController } from './controllers.js';

aiToolForRoute(InvoicesController, 'plain', { name: 'billing.invoice.plain', description: 'Reads the plain view.', access: { permission: 'invoice:read' } });
aiToolForRoute(ReportsController, 'archived', { name: 'billing.report.archived' });
aiToolForRoute(PaymentsController, 'list', { name: 'billing.payment.list' });
aiToolForRoute(PaymentsAdmin, 'refund', { name: 'billing.payment.refund' });
