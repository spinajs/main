import { CliCommand, Command, Option } from '@spinajs/cli';
import { InvalidArgument } from '@spinajs/exceptions';
import { TENANT_STATES, tenantRegistry } from '@spinajs/tenancy';
import type { TenantState } from '@spinajs/tenancy';

import { messageOf } from '../../lifecycle/announce.js';
import { isTenantState } from '../../state-machine.js';
import { recordLine } from '../support.js';
import type { Print } from '../support.js';

@Command('tenant:list', 'Lists the tenants: id, state, slug, schema, domains, name')
@Option('--state <state...>', false, 'only these states; default every state')
export class TenantListCommand extends CliCommand {
  public Print: Print = (line) => console.log(line);

  public async execute(options: { readonly state?: string[] }): Promise<void> {
    const states: TenantState[] = (options.state ?? [...TENANT_STATES]).map((state) => {
      if (!isTenantState(state)) throw new InvalidArgument(`tenant:list: ${state} is not a tenant state (${TENANT_STATES.join(', ')})`, 'state');
      return state;
    });
    let count = 0;
    try {
      for await (const record of (await tenantRegistry()).list({ states })) {
        this.Print(recordLine(record));
        count += 1;
      }
    } catch (err) {
      // TEN-Q11 = keep: one unreadable row stops the list; the message names it.
      this.Print(`stopped after ${count} tenant(s): ${messageOf(err)}`);
      process.exitCode = 1;
      return;
    }
    this.Print(`${count} tenant(s)`);
  }
}
