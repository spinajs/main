import { Argument, CliCommand, Command } from '@spinajs/cli';

import { cliLifecycle, refuseTenantOption } from '../support.js';
import type { Print } from '../support.js';

@Command('tenant:resume', 'Lets a suspended tenant in again')
@Argument('id', true, 'tenant id')
export class TenantResumeCommand extends CliCommand {
  public Print: Print = (line) => console.log(line);

  public async execute(id: string): Promise<void> {
    refuseTenantOption('tenant:resume');
    await (await cliLifecycle()).resume(id);
    this.Print(`resumed ${id}`);
  }
}
