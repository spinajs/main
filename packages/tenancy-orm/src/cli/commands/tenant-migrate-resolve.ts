import { Argument, CliCommand, Command, Option } from '@spinajs/cli';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

import { DefaultTenantLifecycle } from '../../lifecycle/lifecycle.js';
import { cliLifecycle, refuseTenantOption } from '../support.js';
import type { Print } from '../support.js';

@Command({ nameAndArgs: 'tenant:migrate-resolve', description: "Records the outcome of a FAILED migration in one tenant's schema, as migrate-resolve does for a shared one", allowExcessArguments: false })
@Argument('id', true, 'tenant id')
@Argument('migration', true, 'migration class name')
@Option('--applied', false, 'the change IS in the schema')
@Option('--rolled-back', false, 'the change is NOT in the schema; it runs again on the next migrate')
export class TenantMigrateResolveCommand extends CliCommand {
  public Print: Print = (line) => console.log(line);

  public async execute(id: string, migration: string, options: { readonly applied?: boolean; readonly rolledBack?: boolean }): Promise<void> {
    refuseTenantOption('tenant:migrate-resolve');
    const applied = options.applied === true;
    if (applied === (options.rolledBack === true)) throw new InvalidArgument('tenant:migrate-resolve: give exactly one of --applied and --rolled-back', 'applied');
    const lifecycle = await cliLifecycle();
    if (!(lifecycle instanceof DefaultTenantLifecycle)) throw new InvalidOperation('tenant:migrate-resolve needs the DefaultTenantLifecycle');
    await lifecycle.resolveMigration(id, migration, applied ? 'applied' : 'rolled-back');
    this.Print(`${id}: ${migration} is recorded as ${applied ? 'applied' : 'rolled back'}`);
  }
}
