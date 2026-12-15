import { Argument, CliCommand, Command } from '@spinajs/cli';

import { cliLifecycle, refuseTenantOption } from '../support.js';
import type { Print } from '../support.js';

@Command('tenant:migrate', "Applies what one tenant's schema misses, also of a suspended tenant (migrate-up --all-tenants does every tenant)")
@Argument('id', true, 'tenant id')
export class TenantMigrateCommand extends CliCommand {
  public Print: Print = (line) => console.log(line);

  public async execute(id: string): Promise<void> {
    refuseTenantOption('tenant:migrate');
    const report = await (await cliLifecycle()).migrate(id);
    this.Print(`${report.tenant}: ${report.status}${report.executed.length > 0 ? ` ( ${report.executed.join(', ')} )` : ''}`);
  }
}
