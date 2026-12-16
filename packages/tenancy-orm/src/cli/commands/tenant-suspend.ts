import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

import { cliLifecycle, refuseTenantOption } from '../support.js';
import type { Print } from '../support.js';

@Command({ nameAndArgs: 'tenant:suspend', description: 'Suspends a tenant: every request, job and command of it is refused, its connections close', allowExcessArguments: false })
@Argument('id', true, 'tenant id')
@Option('-r, --reason <reason>', true, 'why; recorded with the tenant and in the audit trail')
export class TenantSuspendCommand extends CliCommand {
  public Print: Print = (line) => console.log(line);

  public async execute(id: string, options: { readonly reason: string }): Promise<void> {
    refuseTenantOption('tenant:suspend');
    await (await cliLifecycle()).suspend(id, options.reason);
    this.Print(`suspended ${id}`);
  }
}
