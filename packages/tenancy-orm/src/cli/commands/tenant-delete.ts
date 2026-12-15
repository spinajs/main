import { Argument, CliCommand, Command, Option } from '@spinajs/cli';
import { InvalidArgument } from '@spinajs/exceptions';

import { cliLifecycle, refuseTenantOption } from '../support.js';
import type { Print } from '../support.js';

@Command({ nameAndArgs: 'tenant:delete', description: 'Deletes a suspended tenant for good: its data parts, schema, rows; run it again to finish a deletion that failed', allowExcessArguments: false })
@Argument('id', true, 'tenant id')
@Option('-r, --reason <reason>', true, 'why; recorded in the audit trail')
@Option('--confirm <id>', true, 'the tenant id again (TL-13)')
@Option('--keep-export', false, "keep the tenant's exports that lie in its own files")
@Option('--leave-bridge <module...>', false, 'a bridge the tenant was served with that the application no longer has; its data stays, and the audit event says so')
export class TenantDeleteCommand extends CliCommand {
  public Print: Print = (line) => console.log(line);

  public async execute(id: string, options: { readonly reason: string; readonly confirm: string; readonly keepExport?: boolean; readonly leaveBridge?: string[] }): Promise<void> {
    refuseTenantOption('tenant:delete');
    if (options.confirm !== id) throw new InvalidArgument(`tenant:delete: confirm the deletion with --confirm ${id}`, 'confirm');
    await (await cliLifecycle()).delete(id, { reason: options.reason, keepExport: options.keepExport === true, leaveBridges: options.leaveBridge ?? [] });
    this.Print(`deleted ${id}`);
  }
}
