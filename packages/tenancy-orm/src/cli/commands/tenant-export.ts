import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

import { cliLifecycle, refuseTenantOption } from '../support.js';
import type { Print } from '../support.js';

@Command({ nameAndArgs: 'tenant:export', description: "Writes a tenant's data to a file provider: one JSON Lines file per model, its files, manifest.json", allowExcessArguments: false })
@Argument('id', true, 'tenant id')
@Option('--fs <fs>', true, 'file provider')
@Option('--path <path>', true, 'folder in it; must not hold an export')
export class TenantExportCommand extends CliCommand {
  public Print: Print = (line) => console.log(line);

  public async execute(id: string, options: { readonly fs: string; readonly path: string }): Promise<void> {
    refuseTenantOption('tenant:export');
    const report = await (await cliLifecycle()).export(id, { fs: options.fs, path: options.path });
    this.Print(`exported ${id} to ${report.target.fs}:${report.target.path} (${report.models.length} model(s), ${report.parts.length} part(s))`);
  }
}
