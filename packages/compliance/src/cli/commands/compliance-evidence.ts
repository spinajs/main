import { resolve } from 'node:path';
import { CliCommand, Command, CommanderCommand, Option } from '@spinajs/cli';
import { readManifest } from '@spinajs/manifest';

// Through the package entry: a CLI process may load nothing else of this package, and the entry registers the sources.
import { collectEvidence, writeEvidence } from '../../index.js';
import { errorMessage } from '@spinajs/exceptions';

export interface ComplianceEvidenceOptions {
  readonly from: string;
  readonly to: string;
  readonly out: string;
  readonly manifest: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const END_OF_DAY = 'T23:59:59.999Z';

/** An ISO 8601 date or a time with its offset; `new Date()` alone takes `Oct 1` and reads a time without offset as local. */
function dateOf(option: string, value: string, endOfDay: boolean): Date {
  const date = DATE.test(value) ? new Date(endOfDay ? `${value}${END_OF_DAY}` : value) : DATE_TIME.test(value) ? new Date(value) : undefined;
  // `2026-02-31` parses as 3 March: the day must survive the round trip.
  const day = value.slice(0, 10);
  const real = new Date(`${day}T00:00:00Z`);
  if (date === undefined || Number.isNaN(date.getTime()) || Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== day) throw new Error(`compliance: ${option} ${value} is not an ISO 8601 date or time`);
  return date;
}

@Command('compliance:evidence', 'Writes the compliance evidence of a time window into a new directory: one JSON file per section, README.md with the controls each section is evidence for, index.json with the SHA-256 of every file; with @spinajs/tenancy, --tenant <id> for one tenant or --all-tenants <reason> for every tenant')
@Option('--from <date>', true, 'start of the window, an ISO 8601 date or time')
@Option('--to <date>', true, 'end of the window, an ISO 8601 date (the whole day) or time')
@Option('-o, --out <dir>', true, 'directory to write the evidence to, missing or empty')
@Option('-m, --manifest <path>', false, 'manifest file written by spinajs build', 'app.manifest.json')
export class ComplianceEvidenceCommand extends CliCommand {
  protected out(line: string): void {
    process.stdout.write(`${line}\n`);
  }

  protected err(line: string): void {
    process.stderr.write(`${line}\n`);
  }

  public async execute(options: ComplianceEvidenceOptions, command: CommanderCommand): Promise<void> {
    try {
      // --tenant and --all-tenants are program options (TenantCliHook): the subcommand's own opts() never holds them.
      const globals: Record<string, unknown> = command.optsWithGlobals();
      const program = command.parent ?? command;
      if (program.options.some((o) => o.long === '--all-tenants') && typeof globals.tenant !== 'string' && typeof globals.allTenants !== 'string') {
        throw new Error('compliance: name one tenant with --tenant <id>, or read every tenant with --all-tenants <reason>');
      }
      const from = dateOf('--from', options.from, false);
      const to = dateOf('--to', options.to, true);
      if (from > to) throw new Error(`compliance: --from ${options.from} is after --to ${options.to}`);
      const manifest = await readManifest(resolve(process.cwd(), options.manifest));
      const bundle = await collectEvidence(manifest, { from, to }, { scope: typeof globals.tenant === 'string' ? 'current' : 'all' });
      const dir = resolve(process.cwd(), options.out);
      const { files, gaps } = await writeEvidence(bundle, dir);
      this.out(`evidence written to ${dir}: ${files.length} files, ${bundle.sections.length} sections`);
      for (const gap of gaps) this.out(`gaps in ${gap}`);
      for (const note of bundle.notes) this.out(`not collected: ${note}`);
    } catch (e) {
      this.err(errorMessage(e));
      process.exitCode = 1;
    }
  }
}
