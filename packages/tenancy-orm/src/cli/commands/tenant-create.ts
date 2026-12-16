import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

import { cliLifecycle, recordLine, refuseTenantOption, settingsOption } from '../support.js';
import type { Print } from '../support.js';

interface TenantCreateOptions {
  readonly slug?: string;
  readonly name?: string;
  readonly domain?: string[];
  readonly schema?: string;
  readonly settings?: string;
}

@Command({ nameAndArgs: 'tenant:create', description: 'Provisions a tenant: its row, its schema and tables in schema mode, the seeders, then active; run it again to finish a provisioning that failed', allowExcessArguments: false })
@Argument('id', true, 'tenant id: 1 to 64 characters of a-z, 0-9, "_" and "-"')
@Option('--slug <slug>', false, 'default: the id')
@Option('--name <name>', false, 'display name; default: the id')
@Option('--domain <domain...>', false, 'host names the tenant answers to')
@Option('--schema <schema>', false, 'schema of a schema-mode tenant; default t_<id>')
@Option('--settings <json>', false, 'the tenant settings, a JSON object')
export class TenantCreateCommand extends CliCommand {
  public Print: Print = (line) => console.log(line);

  public async execute(id: string, options: TenantCreateOptions): Promise<void> {
    refuseTenantOption('tenant:create');
    const settings = settingsOption(options.settings);
    const record = await (await cliLifecycle()).provision({
      id,
      slug: options.slug ?? id,
      name: options.name ?? id,
      domains: options.domain ?? [],
      ...(options.schema === undefined ? {} : { placement: { kind: 'schema', schema: options.schema } }),
      ...(settings === undefined ? {} : { settings }),
    });
    this.Print(`provisioned ${recordLine(record)}`);
  }
}
