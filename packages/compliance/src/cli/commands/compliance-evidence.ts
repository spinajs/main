import { resolve } from 'node:path';
import { CliCommand, Command, Option } from '@spinajs/cli';
import { readManifest } from '@spinajs/manifest';

// Through the package entry: a CLI process may load nothing else of this package, and the entry registers the sources.
import { collectEvidence, writeEvidence } from '../../index.js';

export interface ComplianceEvidenceOptions {
  readonly from: string;
  readonly to: string;
  readonly out: string;
  readonly manifest: string;
  /** Set by `TenantCliHook` of `@spinajs/tenancy`, which also runs the command in that tenant's scope. */
  readonly tenant?: string;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

@Command('compliance:evidence', 'Writes the compliance evidence of a time window into a directory: one JSON file per section, README.md with the controls each section is evidence for, index.json with the SHA-256 of every file; with --tenant one tenant, else every tenant (--all-tenants <reason> inside a tenancy app)')
@Option('--from <date>', true, 'start of the window, an ISO 8601 date or time')
@Option('--to <date>', true, 'end of the window, an ISO 8601 date or time')
@Option('-o, --out <dir>', true, 'directory to write the evidence to')
@Option('-m, --manifest <path>', false, 'manifest file written by spinajs build', 'app.manifest.json')
export class ComplianceEvidenceCommand extends CliCommand {
  protected out(line: string): void {
    process.stdout.write(`${line}\n`);
  }

  protected err(line: string): void {
    process.stderr.write(`${line}\n`);
  }

  public async execute(options: ComplianceEvidenceOptions): Promise<void> {
    try {
      const from = new Date(options.from);
      const to = new Date(options.to);
      if (Number.isNaN(from.getTime())) throw new Error(`compliance: --from ${options.from} is not a date`);
      if (Number.isNaN(to.getTime())) throw new Error(`compliance: --to ${options.to} is not a date`);
      if (from > to) throw new Error(`compliance: --from ${options.from} is after --to ${options.to}`);
      const manifest = await readManifest(resolve(process.cwd(), options.manifest));
      const bundle = await collectEvidence(manifest, { from, to }, { scope: typeof options.tenant === 'string' ? 'current' : 'all' });
      const dir = resolve(process.cwd(), options.out);
      const { files } = await writeEvidence(bundle, dir);
      this.out(`evidence written to ${dir}: ${files.length} files, ${bundle.sections.length} sections`);
      for (const note of bundle.notes) this.out(`not collected: ${note}`);
    } catch (e) {
      this.err(messageOf(e));
      process.exitCode = 1;
    }
  }
}
