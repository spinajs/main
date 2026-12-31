import { aiToolForRoute } from '@spinajs/ai-tools';
import { InvoicesController } from './controllers.js';

aiToolForRoute(InvoicesController, 'plain', { name: 'billing.invoice.plain', description: 'Reads the plain view.', access: { permission: 'invoice:read' } });
