import 'mocha';
import { expect } from 'chai';
import { audit } from '@spinajs/audit';
import '@spinajs/audit-orm';
import { DI } from '@spinajs/di';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import '@spinajs/tenancy/workflow';
import '@spinajs/tenancy-orm';
import { Workflow, WorkflowDefinition, WorkflowService } from '@spinajs/workflow';
import type { WorkflowContext } from '@spinajs/workflow';

import { bootWorkflowWithAudit, engine } from './support/env.js';

// Unique class names: DI shares instances by class name across the test files of one mocha process.
@Workflow('awf-tenant')
export class AwfTenantsTwo extends WorkflowDefinition<null, number> {
  public async run(ctx: WorkflowContext<null>): Promise<number> {
    const one = await ctx.step('one', () => 1);
    return one + (await ctx.step('two', () => 2));
  }
}

describe('workflow audit events of two tenants', function () {
  this.timeout(60000);

  afterEach(() => DI.dispose());

  it("reads only acme's events inside acme, its step events included, each with tenant acme", async () => {
    // the default trail: the audit_event table of @spinajs/audit-orm, confined to the tenant scope by @spinajs/tenancy-orm
    await bootWorkflowWithAudit({ trails: {}, workflowAudit: { trail: 'default' }, extra: { tenancy: { tenants: [{ id: 'acme' }, { id: 'globex' }] } } });
    const service = await DI.resolve(WorkflowService);
    const acme = await runInTenant('acme', () => service.start('awf-tenant', null));
    const globex = await runInTenant('globex', () => service.start('awf-tenant', null));
    const eng = await engine();
    // one activation per tick on sqlite
    await eng.tick();
    await eng.tick();
    await audit().flush();

    const all = await runAcrossTenants('test', () => audit().trail('default').since(0));
    expect(all.map((e) => [e.subject?.id, e.tenant]).filter(([id]) => id === globex.id)).to.have.length(4);

    const seen = await runInTenant('acme', () => audit().trail('default').since(0));
    expect(seen.map((e) => [e.action, e.subject?.id, e.tenant])).to.deep.equal([
      ['workflow.instance.started', acme.id, 'acme'],
      ['workflow.step.finished', acme.id, 'acme'],
      ['workflow.step.finished', acme.id, 'acme'],
      ['workflow.instance.finished', acme.id, 'acme'],
    ]);
  });
});
