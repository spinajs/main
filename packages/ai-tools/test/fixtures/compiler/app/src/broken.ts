import { AiTool, aiToolForRoute } from '@spinajs/ai-tools';
import { InvoicesController } from './controllers.js';

const dynamic = (): string => 'billing.dynamic.name';
const shared = { name: 'billing.broken.constant' };

export class BrokenTools {
  @AiTool({ name: dynamic(), access: { permission: 'invoice:read' } })
  public async computedName(): Promise<void> {}

  @AiTool(shared)
  public async constantOptions(): Promise<void> {}
}

aiToolForRoute(InvoicesController, 'missing', { name: 'billing.broken.route', access: { permission: 'invoice:read' } });
aiToolForRoute(InvoicesController, 'close', { name: 'billing.broken.read', effect: 'read' });

const name = 'billing.broken.shorthand';
const access = { permission: 'invoice:read' };
const schema = (): Record<string, unknown> => ({ type: 'object' });

export class UnreadableOptions {
  @AiTool({ name })
  public async shorthandName(): Promise<void> {}

  @AiTool({ name: 'billing.broken.access', access: access })
  public async constantAccess(): Promise<void> {}

  @AiTool({ name: 'billing.broken.resource', access: { permission: 'invoice:read', resource: { type: 'invoice', id: dynamic() } } })
  public async computedResource(): Promise<void> {}

  @AiTool({ name: 'billing.broken.input', input: schema() })
  public async computedInput(): Promise<void> {}

  @AiTool({ name: 'billing.broken.partial', output: { enum: ['a', dynamic()] } })
  public async partlyReadSchema(): Promise<void> {}

  @AiTool({ ...shared, name: 'billing.broken.spread' })
  public async spreadOptions(): Promise<void> {}

  @AiTool({ name: 'billing.broken.guard', access: { ...access } })
  public async spreadAccess(): Promise<void> {}
}
