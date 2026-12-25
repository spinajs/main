import { readFile } from 'node:fs/promises';
import { CliCommand, Command, Option } from '../index.js';
import { loadIr } from '../authz-ir.js';
import { writeOutput } from '../write-output.js';

interface AuthzExportOptions {
  ir: string;
  format: 'openfga';
  out?: string;
  strict?: boolean;
}

@Command('authz:export', 'Writes the policy IR as an OpenFGA model')
@Option({ flags: '--ir <path>', description: 'canonical PolicyIR JSON file', defaultValue: 'authz.ir.json' })
@Option({ flags: '--format <format>', description: 'output format', defaultValue: 'openfga', choices: ['openfga'] })
@Option({ flags: '-o, --out <path>', description: 'write the model to this file instead of stdout' })
@Option({ flags: '--strict', description: 'fail when a part of the policy has no exact OpenFGA form' })
export class AuthzExport extends CliCommand {
  protected write(text: string): void {
    process.stdout.write(text);
  }

  public async execute(options: AuthzExportOptions): Promise<void> {
    const ir = await loadIr();
    const { dsl, warnings } = ir.writeOpenFga(JSON.parse(await readFile(options.ir, 'utf8')) as unknown, { strict: options.strict === true });
    for (const w of warnings) console.error(`authz:export: ${w}`);
    if (options.out === undefined) return this.write(dsl);
    console.log(`OpenFGA model written to ${await writeOutput(options.out, dsl)}`);
  }
}
