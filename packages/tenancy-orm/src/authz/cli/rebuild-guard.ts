import { CliCommandHook } from '@spinajs/cli';
import type { CliHookCommand } from '@spinajs/cli';
import { Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { tenantScope } from '@spinajs/tenancy';

// authz-orm's commands that compute a whole authz table from the resource tables. Not exported: the Cli lists every
// export of a file in system.dirs.cli.
const WHOLE_TABLE_COMMANDS: readonly string[] = ['authz:ancestors-rebuild', 'authz:ancestors-verify'];

/**
 * Refuses those commands inside a tenant scope (`--tenant <id>`): they would read that tenant's rows only and treat
 * every other tenant's links as gone. Of the default order, so it runs inside `TenantCliHook` and sees the scope the
 * command line names.
 */
@Injectable(CliCommandHook)
export class AuthzRebuildTenantGuard extends CliCommandHook {
  public async aroundExecute<T>(command: CliHookCommand, next: () => Promise<T>): Promise<T> {
    const scope = tenantScope();
    if (scope?.kind !== 'tenant' || !WHOLE_TABLE_COMMANDS.includes(command.name)) return next();
    throw new InvalidOperation(
      `tenancy-orm: ${command.name} computes authz_resource_ancestor for every tenant at once; inside tenant ${scope.tenant.id} it would read the rows of ${scope.tenant.id} only and take every other tenant's links for stale. Run it with --all-tenants <reason>, not --tenant`,
    );
  }
}
